// One of the game's locations around a ship: the panorama the game baked
// there as surroundings and floor, and the lamps that reach the spot.
import * as THREE from 'three';
import { GroundedSkybox } from 'three/addons/objects/GroundedSkybox.js';
import { gameLight } from './game-light';
import type { Location } from './types';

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
	if (place.surroundings.height === null || lamps <= 0) return 1;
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
	/** For `scene.background` where there is no floor to stand on, turned like the environment. */
	readonly background: THREE.Texture | null;
	/** The star's light, for the exposure; missing where none shines. */
	readonly incident: number | undefined;
	private readonly blurred: THREE.WebGLRenderTarget;
	private readonly panorama: THREE.DataTexture;
	private readonly floor: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial> | null = null;
	private readonly lights: THREE.SpotLight[] = [];
	private readonly lampScale: number;
	private sky: GroundedSkybox | null = null;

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
		const grounded = place.surroundings.height !== null;
		this.background = grounded ? null : this.panorama;
		if (!grounded) return;
		this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: FLOOR_SHADOW }));
		this.floor.receiveShadow = true;
		this.root.add(this.floor);
	}

	/**
	 * Stand a ship in it, or float it in space: `centre` and `radius` of its
	 * bounds, `lowest` the height of its lowest point.
	 */
	fit(centre: THREE.Vector3, radius: number, lowest: number) {
		const { height, radius: walls } = this.place.surroundings;
		const ground = height === null ? centre.z : lowest;
		this.root.position.set(centre.x, centre.y, ground);
		this.dropSky();
		if (height !== null && this.floor) {
			this.floor.scale.setScalar(radius * 8);
			this.floor.position.z = 0.01;
			// The camera has to stay inside, whatever the ship's size.
			this.sky = new GroundedSkybox(this.panorama, height, Math.max(walls, radius * 5));
			this.sky.rotation.copy(UPRIGHT);
			this.sky.position.z = height;
			this.sky.renderOrder = -1;
			this.root.add(this.sky);
		}

		this.dropLights();
		const middle = new THREE.Vector3(0, 0, centre.z - ground);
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
				at.set(...lamp.position);
				const away = at.distanceTo(middle);
				light = gameLight({
					color: new THREE.Color().setRGB(...lamp.color),
					intensity: lamp.intensity * this.lampScale,
					range: lamp.range,
					bulbRadius: lamp.bulb_radius,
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
				light.shadow.camera.near = Math.max(0.1, away - radius * 2);
				light.shadow.camera.far = away + radius * 4;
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

	private dropSky() {
		if (!this.sky) return;
		this.root.remove(this.sky);
		this.sky.geometry.dispose();
		(this.sky.material as THREE.Material).dispose();
		this.sky = null;
	}

	dispose() {
		this.dropLights();
		this.dropSky();
		this.floor?.geometry.dispose();
		this.floor?.material.dispose();
		this.blurred.dispose();
		this.panorama.dispose();
	}
}
