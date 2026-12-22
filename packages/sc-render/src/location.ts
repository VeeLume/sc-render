// One of the game's locations around a ship: the panorama the game baked
// there as surroundings and floor, and the lamps that reach the spot.
import * as THREE from 'three';
import { gameLight } from './game-light';
import type { Location, Room } from './types';

/** How dark the strongest lamp's shadow is on the panorama's floor. */
const FLOOR_SHADOW = 0.5;

/**
 * How much of its light the floor reflects, assumed for every place. The
 * authored lamp intensities do not say how bright a lamp ends up: the
 * containers use different scales, and StarBreaker needs 2 to 2.5 times the
 * authored light in this very hangar. The panorama shows the floor under the
 * lamps, so they are scaled until such a floor would look like that. 0.45
 * gives the hangar StarBreaker's factor.
 */
const FLOOR_ALBEDO = 0.45;
/** Past this the panorama's floor is lit by something else. */
const MOST_SCALE = 4;

/**
 * Lights in every location, used or not: three compiles each material for
 * the number and kind of lights, so a fixed set makes switching cheap. The
 * first casts the one shadow (each map costs a sampler, see materials.ts).
 */
const SLOTS = 4;
/** The star's distance in ship radii: far enough that its rays are parallel. */
const STAR_DISTANCE = 60;

/** Turns the panorama's y-up frame into the ship's z-up one. */
const UPRIGHT = new THREE.Euler(Math.PI / 2, 0, 0);

/** Room left around the ship, in ship radii. */
const CLEARANCE = 1.1;

/**
 * The panorama on the walls of the room it was captured in, so straight walls
 * stay straight. Seen from outside, the near walls are not drawn.
 */
function roomWalls(panorama: THREE.Texture, room: Room): THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial> {
	const [min, max] = [new THREE.Vector3(...room.min), new THREE.Vector3(...room.max)];
	const size = max.clone().sub(min);
	const middle = max.clone().add(min).multiplyScalar(0.5);
	const geometry = new THREE.BoxGeometry(size.x, size.y, size.z).translate(middle.x, middle.y, middle.z);
	const material = new THREE.ShaderMaterial({
		uniforms: { panorama: { value: panorama } },
		vertexShader: `varying vec3 way;
void main() {
	way = position;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
		// The location's (x, y, z) is the panorama's (x, z, -y).
		fragmentShader: `#include <common>
uniform sampler2D panorama;
varying vec3 way;
void main() {
	gl_FragColor = vec4(texture2D(panorama, equirectUv(normalize(vec3(way.x, way.z, -way.y)))).rgb, 1.0);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
		side: THREE.BackSide,
		depthWrite: false
	});
	return new THREE.Mesh(geometry, material);
}

const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** The panorama's floor right below, and the light a surface there gets from above, both as luminance. */
function floorOf(image: { width: number; height: number; data: Uint16Array }) {
	let [floor, floorArea, above, aboveArea] = [0, 0, 0, 0];
	const half = THREE.DataUtils.fromHalfFloat;
	for (let row = 0; row < image.height; row += 4) {
		const elevation = ((row + 0.5) / image.height - 0.5) * Math.PI;
		const down = elevation < -Math.PI / 3;
		if (!down && elevation < 0) continue;
		const area = Math.cos(elevation) * (down ? 1 : Math.sin(elevation));
		for (let col = 0; col < image.width; col += 4) {
			const at = (row * image.width + col) * 4;
			const light = area * luminance(half(image.data[at]), half(image.data[at + 1]), half(image.data[at + 2]));
			if (down) {
				floor += light;
				floorArea += area;
			} else {
				above += light;
				aboveArea += area;
			}
		}
	}
	return { floor: floor / floorArea, above: above / aboveArea };
}

/** What the lamps should be scaled by; see `FLOOR_ALBEDO`. */
function lampScale(place: Location, image: { width: number; height: number; data: Uint16Array }): number {
	const lamps = place.lights.reduce((sum, l) => {
		const d = Math.hypot(...l.position);
		const fade = Math.min(1, Math.max(0, (1 - d / l.range) * 5));
		return sum + (luminance(...l.color) * l.intensity * Math.max(0, l.position[2] / d) * fade ** 2) / Math.max(d, l.bulb_radius) ** 2;
	}, 0);
	if (place.surroundings.room === null || lamps <= 0) return 1;
	const { floor, above } = floorOf(image);
	return THREE.MathUtils.clamp((floor / FLOOR_ALBEDO - above) / lamps, 0, MOST_SCALE);
}

export class LocationRig {
	/** Add to the scene; `fit` places it. */
	readonly root = new THREE.Group();
	/** For `scene.environment`, with `environmentRotation` set to `rotation`. */
	readonly environment: THREE.Texture;
	readonly rotation = UPRIGHT;
	/** For `scene.environmentIntensity`. */
	readonly intensity: number;
	/** For `scene.background`, turned like the environment. */
	readonly background: THREE.Texture;
	/** The star's light, for the exposure; missing where none shines. */
	readonly incident: number | undefined;
	private readonly blurred: THREE.WebGLRenderTarget;
	private readonly panorama: THREE.DataTexture;
	private readonly floor: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial> | null = null;
	private readonly lights: THREE.SpotLight[] = [];
	private readonly lampScale: number;
	private walls: ReturnType<typeof roomWalls> | null = null;

	constructor(
		renderer: THREE.WebGLRenderer,
		readonly place: Location,
		image: { width: number; height: number; data: Uint16Array }
	) {
		this.panorama = new THREE.DataTexture(image.data as Uint16Array<ArrayBuffer>, image.width, image.height, THREE.RGBAFormat, THREE.HalfFloatType);
		this.panorama.mapping = THREE.EquirectangularReflectionMapping;
		this.panorama.wrapS = THREE.RepeatWrapping;
		this.panorama.minFilter = this.panorama.magFilter = THREE.LinearFilter;
		this.panorama.needsUpdate = true;
		const pmrem = new THREE.PMREMGenerator(renderer);
		this.blurred = pmrem.fromEquirectangular(this.panorama);
		this.environment = this.blurred.texture;
		pmrem.dispose();
		this.intensity = place.surroundings.intensity;
		this.lampScale = lampScale(place, image);
		this.incident = place.star ? luminance(...place.star.color) : undefined;
		this.background = this.panorama;
		if (!place.surroundings.room) return;
		this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: FLOOR_SHADOW }));
		this.floor.receiveShadow = true;
		this.root.add(this.floor);
	}

	/**
	 * Stand a ship in it, or float it in space: `centre` and `radius` of its
	 * bounds, `lowest` the height of its lowest point.
	 */
	fit(centre: THREE.Vector3, radius: number, lowest: number) {
		const { room } = this.place.surroundings;
		const ground = room ? lowest : centre.z;
		const spot = new THREE.Vector2();
		let scale = 1;
		this.dropWalls();
		if (room && this.floor) {
			// A ship too big for the room gets a bigger room of the same shape
			// and lamps that light it alike. One too near a wall is moved off it.
			const space = radius * CLEARANCE;
			scale = Math.max(1, ...[0, 1].map((i) => (2 * space) / (room.max[i] - room.min[i])));
			const clear = (i: number) => THREE.MathUtils.clamp(0, room.min[i] * scale + space, room.max[i] * scale - space);
			spot.set(clear(0), clear(1));
			this.floor.scale.setScalar(radius * 8);
			this.floor.position.set(spot.x, spot.y, 0.01);
			this.walls = roomWalls(this.panorama, room);
			this.walls.scale.setScalar(scale);
			this.walls.position.z = -room.min[2] * scale;
			this.walls.renderOrder = -1;
			this.root.add(this.walls);
		}
		this.root.position.set(centre.x - spot.x, centre.y - spot.y, ground);

		this.dropLights();
		const middle = new THREE.Vector3(spot.x, spot.y, centre.z - ground);
		const { star, lights } = this.place;
		const wide = radius * 1.3;
		for (let i = 0; i < SLOTS; i++) {
			const lamp = lights[star ? i - 1 : i];
			const at = new THREE.Vector3();
			let light: THREE.SpotLight;
			if (star && i === 0) {
				const far = radius * STAR_DISTANCE;
				at.set(...star.direction).setLength(far).add(middle);
				// Within its bulb a light does not fall off.
				const color = new THREE.Color().setRGB(...star.color);
				light = gameLight({ color, intensity: (far * 2) ** 2, range: far * 10, bulbRadius: far * 2, reach: Math.asin(wide / far) });
			} else if (lamp) {
				at.set(...lamp.position).multiplyScalar(scale);
				const away = at.distanceTo(middle);
				light = gameLight({
					color: new THREE.Color().setRGB(...lamp.color),
					intensity: lamp.intensity * this.lampScale * scale ** 2,
					range: lamp.range * scale,
					bulbRadius: lamp.bulb_radius * scale,
					// The reader kept only lamps whose beam reaches the spot, so
					// the cone here just wraps the ship, for a sharp shadow map.
					reach: Math.min(1.35, Math.asin(Math.min(1, wide / away)))
				});
			} else {
				at.set(0, 0, radius * 10);
				light = gameLight({ color: new THREE.Color(0, 0, 0), intensity: 0, range: 1, bulbRadius: 1, reach: 0.1 });
			}
			light.position.copy(at);
			light.target.position.copy(middle);
			if (i === 0) {
				const away = at.distanceTo(middle);
				light.castShadow = true;
				light.shadow.mapSize.set(2048, 2048);
				// Any nearer to the lamp, and the bias spans metres at the ship.
				// The far end is the lamp's range, set by three.
				light.shadow.camera.near = Math.max(away * 0.2, away - radius * 2);
				light.shadow.bias = -0.0005;
				light.shadow.normalBias = 0.02;
			}
			this.root.add(light, light.target);
			this.lights.push(light);
		}
	}

	private dropLights() {
		for (const l of this.lights) {
			this.root.remove(l, l.target);
			l.dispose();
		}
		this.lights.length = 0;
	}

	private dropWalls() {
		if (!this.walls) return;
		this.root.remove(this.walls);
		this.walls.geometry.dispose();
		this.walls.material.dispose();
		this.walls = null;
	}

	dispose() {
		this.dropLights();
		this.dropWalls();
		this.floor?.geometry.dispose();
		this.floor?.material.dispose();
		this.blurred.dispose();
		this.panorama.dispose();
	}
}
