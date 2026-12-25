// A stage to stand a figure on: a room built from the game's own pieces, read
// from the user's install by path, with lamps that light the figure in place
// of the inventory's rig. Falloff, exposure and curve are the game's
// (game-light.ts).
import * as THREE from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { buildScene } from './assemble';
import { clipLight, gameLight, meter, softShadow, type LightBox } from './game-light';
import type { Library } from './library';
import type { ContainerLamp } from './types';

type Vec3 = [number, number, number];

/** One of the game's models. Metres: the figure stands at 0 0 0, the camera is towards -Y, up is +Z. */
export interface StagePiece {
	geometry: string;
	material?: string;
	at: Vec3;
	/** Degrees about the vertical. */
	turn?: number;
}

/** A lamp in the units the game's containers use. */
export interface StageLamp {
	at: Vec3;
	to: Vec3;
	/** Linear. */
	color: Vec3;
	intensity: number;
	range: number;
	/** Half the cone's angle in degrees. */
	reach: number;
	/** Its radius: a bigger lamp has wider highlights and a softer shadow. */
	size: number;
	shadow?: boolean;
}

/** The lit part of a lamp, where the game's material glows: a tube, or a pane that faces the camera. */
export interface StageGlow {
	at: Vec3;
	/** Radius, and a tube's height. */
	radius: number;
	height?: number;
	color: Vec3;
	/** How bright it is to the room around it, in the lamps' units. */
	radiance: number;
}

/** An unseen plate that keeps the shadowed lamp's light off what is behind it. */
export interface StageShade {
	at: Vec3;
	size: Vec3;
}

/** Where a figure stands in a place of the game, in its container's frame. */
export interface StageSpot {
	figure: Vec3;
	camera: Vec3;
	/** The container's lamps that shine, by name. */
	lamps: string[];
}

/** A place built from an object container: its models and lamps as the files have them. */
export interface StagePlace {
	container: string;
	female: StageSpot;
	male: StageSpot;
}

/** A camera in a stage's own coordinates (metres, +Z up), as the game's are given. */
export interface StageCamera {
	pos: Vec3;
	/** Degrees; 0 looks along +Y, more to the left. */
	yaw: number;
	/** Degrees up. */
	pitch: number;
	/** Vertical field of view, degrees. */
	fov: number;
}

export interface Stage {
	name: string;
	/** Read from the game's files, besides the pieces and lamps given here. */
	place?: StagePlace;
	/** Vertical field of view in degrees. */
	fov: number;
	pieces: StagePiece[];
	lamps: StageLamp[];
	glows: StageGlow[];
	shades: StageShade[];
	/** Stops the picture is brighter (or, below 0, darker) than the game's exposure would make it. */
	stops: number;
	/** Strength of the light the room itself gives back, 1 as it is. */
	bounce: number;
	/** Share of the picture's light that spreads around bright spots. */
	bloom: number;
}

const KIT = 'objects/buildingsets/human/lowtech/bravo/int/';
const LAMP = 'objects/buildingsets/human/common/light/work/industrial/set_d/common_light_work_industrial_set_d_wall_a.cgf';
/** Where the back wall's face is. */
const WALL = 3.5;

// By eye: the game's containers give a tube stand 0.2, which would fill the
// dark part of the floor.
const COLD: Vec3 = [0.55, 0.81, 1];
const WARM: Vec3 = [1, 0.64, 0.38];
/** The warm lamps' shine, which looks yellower than the light they cast. */
const AMBER: Vec3 = [1, 0.55, 0.2];
const TUBE = { intensity: 0.08, range: 6, reach: 80, size: 0.15 };
const FLOOR_LAMP = { intensity: 0.25, range: 15, reach: 50, size: 0.05 };

/** A piece of the room's kit; `skin` is the variant of the kit's material. */
const kit = (path: string, skin: string, x: number, y: number, turn: number, z = -0.25): StagePiece => ({
	geometry: `${KIT}roomsm/${path}.cgf`,
	material: `${KIT}lowtech_bravo_int_${skin}.mtl`,
	at: [x, y, z],
	turn
});

/**
 * The bay of the game's store pictures (the Mining Career Kit), rebuilt from the
 * kit they were made with. No place in the game's files has this room, so where
 * the pieces stand is read off the pictures, and the lamps are matched by eye.
 */
export const DARK_BAY: Stage = {
	name: 'Dark bay',
	fov: 35,
	pieces: [
		kit('wall/roomsm_wall_straight_04x01x04_g', 'grim', 2, 4.5, 180),
		kit('wall/roomsm_wall_cornerin_03x03x04_b', 'grim', 5, 4.5, 180),
		kit('wall/roomsm_wall_cornerin_03x03x04_b', 'grim', -5, 4.5, -90),
		kit('wall/roomsm_wall_straight_04x01x04_e', 'grim', 5, -2.5, 90),
		kit('wall/roomsm_wall_straight_04x01x04_e', 'grim', -5, 1.5, -90),
		kit('addon/roomsm_addon_pillar_a', 'grim_accent', 4.62, 1.76, 90, -0.23),
		kit('floor/roomsm_floor_straight_02x04x0025_b', 'echo11_a', -2, 3.5, -90),
		...[1.5, -2.5, -6.5].flatMap((y) => [
			kit('floor/roomsm_floor_straight_04x04x0025_b', 'echo11_a', -2, y, -90),
			kit('floor/roomsm_floor_straight_04x02x0025_a', 'echo11_a', 2, y, -90),
			kit('floor/roomsm_floor_straight_04x02x0025_a', 'echo11_a', -4, y, -90)
		]),
		kit('floor/roomsm_floor_cornerin_02x02x0025_c', 'echo11_a', 4, 1.5, 90),
		kit('floor/roomsm_floor_cornerin_02x02x0025_c', 'echo11_a', -2, 3.5, 180),
		...[[2, 3.5], [2, 1.5], [-2, 3.5], [6, 3.5]].map(([x, y]) => kit('ceiling/roomsm_ceiling_straight_04x02x005_a', 'grim', x, y, -90, 3.8)),
		...[-1, 1].flatMap((side) => [
			{ geometry: `${KIT}prop/light/light_warm_floor_b.cgf`, at: [side * 2.25, 1.5, 0] as Vec3, turn: 180 },
			{ geometry: LAMP, at: [side * 2, WALL, 0.16] as Vec3 }
		]),
		{ geometry: LAMP, at: [-4, 1.5, 0.16], turn: -90 }
	],
	lamps: [
		// By eye, against the pictures: the main lamp high on the left, its shadow
		// to the right; a weak one in front that ends at the figure; a warm edge
		// from behind on the right; the wall; a red glow at the floor's left; the pillar.
		{ at: [-3, 0.5, 3.6], to: [-0.6, -0.8, 0], color: [0.9, 0.95, 1], intensity: 7, range: 16, reach: 38, size: 0.18, shadow: true },
		{ at: [-0.6, -3.6, 2], to: [0, 0, 1.2], color: [1, 0.95, 0.88], intensity: 8, range: 4.5, reach: 15, size: 0.5 },
		{ at: [2.4, 1.3, 2.6], to: [0, 0, 1.1], color: [1, 0.72, 0.45], intensity: 10, range: 9, reach: 18, size: 0.4 },
		{ at: [0, -1, 2.4], to: [0, WALL, 1.7], color: [1, 0.62, 0.5], intensity: 1.1, range: 9, reach: 60, size: 0.3 },
		{ at: [-3.8, 1.9, 0.5], to: [-3, 1.7, 0], color: [1, 0.08, 0.03], intensity: 0.15, range: 2.2, reach: 80, size: 0.1 },
		{ at: [3.2, -0.6, 1.6], to: [4.6, 1.8, 1.2], color: [1, 0.85, 0.7], intensity: 1, range: 7, reach: 40, size: 0.2 },
		// The lamps in the pictures.
		{ at: [-2.25, 1.4, 1.05], to: [0, 0, 0.9], color: COLD, ...TUBE },
		{ at: [2.25, 1.4, 1.05], to: [0, 0, 0.9], color: WARM, ...TUBE },
		{ at: [-2, WALL - 0.12, 0.2], to: [-1.9, 1.5, 0], color: WARM, ...FLOOR_LAMP },
		{ at: [2, WALL - 0.12, 0.2], to: [1.9, 1.5, 0], color: WARM, ...FLOOR_LAMP }
	],
	glows: [-1, 1].flatMap((side) => {
		const color = side < 0 ? COLD : AMBER;
		return [
			...[0.83, 1.28].map((z) => ({ at: [side * 2.25, 1.5, z] as Vec3, radius: 0.032, height: 0.34, color, radiance: 2 })),
			...[-0.08, 0.08].map((x) => ({ at: [side * 2 + x, WALL - 0.06, 0.16] as Vec3, radius: 0.035, height: 0.11, color: AMBER, radiance: 16 }))
		];
	}),
	// The lit floor ends in a sharp line behind the figure.
	shades: [{ at: [0, 2.5, 0.9], size: [10, 4, 0.02] }],
	stops: -1.4,
	bounce: 1,
	bloom: 0.012
};

const BACKDROP = ['Light_background-001', 'Light_background-004', 'Light_background-005', 'Light_background-006', 'Light_background-007', 'Light_background-008', 'Light_background-009', 'l_bg_hover_light_right-001'];

/**
 * The character creator at its last step. The walls and lamps are the
 * container's, the spots its `TagPoint_*`, the cameras the start of its
 * `NavSpline_test_*_review`, the lamps its `lg_Review_*` groups. Three things
 * are not in the files and come from a screenshot of it: how much the panels
 * glow for a lamp (`linked_light`), the meter at its limit (`meter`), and that
 * there is no `bounce`.
 */
export const CHARACTER_CREATOR: Stage = {
	name: 'Character creator',
	fov: 20,
	place: {
		container: 'objectcontainers/frontend/charactercustomizer/charactercustomizer_pu.socpak',
		female: {
			figure: [0.725, -1.6, 0],
			camera: [1.66, 4.25, 0.95],
			lamps: ['l_review_key_primary-001', 'l_reivew_rim_primary-001', 'l_review_rim-004', 'l_review_rim-005', 'l_review_rim-006', 'l_review_fill-004', 'l_review_fill-005', 'l_review_fill-006', ...BACKDROP]
		},
		male: {
			figure: [-0.175, -1.6, 0],
			camera: [0.25, 4.25, 0.95],
			lamps: ['l_review_key_primary', 'l_reivew_rim_primary', 'l_review_rim-001', 'l_review_rim-002', 'l_review_rim-003', 'l_review_fill-001', 'l_review_fill-002', 'l_review_fill-003', ...BACKDROP]
		}
	},
	pieces: [],
	lamps: [],
	glows: [],
	shades: [],
	stops: 0,
	bounce: 0,
	bloom: 0
};

/** Every stage the package brings. */
export const STAGES: readonly Stage[] = [CHARACTER_CREATOR, DARK_BAY];

/** How bright a lit lamp shows, against white on the screen: past the curve's end, so it burns out. */
const GLOW = 12;

/** A stage's room, built once; `place` puts it around a figure. */
export class StageRoom {
	readonly root = new THREE.Group();
	private readonly lights = new THREE.Group();
	private readonly glows: { material: THREE.MeshBasicMaterial; color: THREE.Color; radiance: number }[] = [];
	/** The place's models and lamps, moved so the figure's spot is at 0 0 0 and the camera towards -Y. */
	private readonly place3d = new THREE.Group();
	private lamps: ContainerLamp[] = [];
	private readonly pictures = new Map<string, THREE.Texture>();
	/** Pieces whose panels a lamp makes shine, by their place in the container. */
	private readonly linked = new Map<number, THREE.Object3D>();
	/** Lamps drawn one at a time: three has too few samplers for all their shadows and pictures at once. */
	private readonly solo: THREE.SpotLight[] = [];
	private readonly boxes = new Map<THREE.Light, LightBox>();
	private light: THREE.WebGLRenderTarget | null = null;
	private readonly film = new Film();

	private constructor(readonly stage: Stage) {
		this.root.matrixAutoUpdate = false;
		this.place3d.matrixAutoUpdate = false;
		this.root.add(this.lights, this.place3d);
	}

	static async build(lib: Library, stage: Stage, log: string[]): Promise<StageRoom> {
		const room = new StageRoom(stage);
		const models = new Map<string, Promise<THREE.Group>>();
		// `own` for a piece whose materials nothing else may share.
		const load = (p: StagePiece, own?: number) => {
			const key = `${p.geometry}|${p.material ?? ''}|${own ?? ''}`;
			let model = models.get(key);
			if (!model) {
				const pieces = [{ geometry: p.geometry, material: p.material ?? null }];
				const part = { record: stage.name, guid: '', pieces, skeleton: null, attachments: [], palette: null, palette_decal: null, hidden_zones: [] };
				model = buildScene(lib, part, log);
				models.set(key, model);
			}
			return model;
		};
		for (const [i, model] of (await Promise.all(stage.pieces.map((p) => load(p)))).entries()) {
			const { at, turn } = stage.pieces[i];
			const piece = model.clone();
			piece.position.set(...at);
			piece.rotation.set(0, 0, THREE.MathUtils.degToRad(turn ?? 0));
			piece.traverse((o) => (o.receiveShadow = true));
			room.root.add(piece);
		}
		if (stage.place) await room.addPlace(lib, stage.place, load, log);
		for (const g of stage.glows) room.addGlow(g);
		for (const { at, size } of stage.shades) {
			const shade = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
			shade.position.set(...at);
			shade.castShadow = true;
			room.root.add(shade);
		}
		return room;
	}

	private async addPlace(lib: Library, place: StagePlace, load: (p: StagePiece, own?: number) => Promise<THREE.Group>, log: string[]) {
		const found = await lib.container(place.container);
		if (!found) {
			log.push(`${place.container}: not read`);
			return;
		}
		const names = new Set([...place.female.lamps, ...place.male.lamps]);
		this.lamps = found.lamps.filter((l) => names.has(l.name));
		for (const n of names) if (!this.lamps.some((l) => l.name === n)) log.push(`${this.stage.name}: no lamp ${n}`);
		await Promise.all([
			...found.pieces.map(async (p, i) => {
				const linked = this.lamps.some((l) => l.linked_piece === i);
				const piece = (await load({ geometry: p.geometry, material: p.material ?? undefined, at: [0, 0, 0] }, linked ? i : undefined)).clone();
				if (linked) this.linked.set(i, piece);
				const [a, b, c] = p.transform;
				piece.applyMatrix4(new THREE.Matrix4(...a, ...b, ...c, 0, 0, 0, 1));
				piece.traverse((o) => (o.receiveShadow = true));
				this.place3d.add(piece);
			}),
			...[...new Set(this.lamps.map((l) => l.texture))].map(async (path) => {
				const picture = path && (await lib.texture(path, 'color', 512));
				if (picture) this.pictures.set(path, picture);
				else if (path) log.push(`${path}: a lamp's picture is missing`);
			})
		]);
	}

	private addGlow({ at, radius, height, color, radiance }: StageGlow) {
		const shape = height
			? new THREE.CylinderGeometry(radius, radius, height, 12).rotateX(Math.PI / 2)
			: new THREE.CircleGeometry(radius, 24).rotateX(Math.PI / 2);
		const lamp = new THREE.Mesh(shape, new THREE.MeshBasicMaterial());
		lamp.position.set(...at);
		this.glows.push({ material: lamp.material, color: new THREE.Color(...color), radiance });
		this.root.add(lamp);
	}

	/** Stand it around the figure: `frame` takes metres to the scene, where one is `scale` long. */
	place(frame: THREE.Matrix4, scale: number, female: boolean) {
		this.root.matrix.copy(frame);
		this.root.matrixWorldNeedsUpdate = true;
		this.dropLights();
		for (const l of this.stage.lamps)
			this.addLamp({ ...l, bulbRadius: l.size, near: 0.5, picture: null }, scale);
		const spot = this.stage.place?.[female ? 'female' : 'male'];
		if (!spot) return;
		const [x, y] = [0, 1].map((i) => spot.camera[i] - spot.figure[i]);
		this.place3d.matrix
			.makeRotationZ(-Math.PI / 2 - Math.atan2(y, x))
			.multiply(new THREE.Matrix4().makeTranslation(-spot.figure[0], -spot.figure[1], -spot.figure[2]));
		this.place3d.matrixWorldNeedsUpdate = true;
		for (const [i, piece] of this.linked) {
			const glow = new THREE.Color(0);
			for (const l of this.lamps) if (l.linked_piece === i && spot.lamps.includes(l.name)) glow.add(new THREE.Color(...l.glow));
			eachMaterial(piece, (m) => m.userData.linkedGlow && m.emissive.copy(glow).multiplyScalar(m.userData.linkedGlow));
		}
		for (const l of this.lamps) {
			if (!spot.lamps.includes(l.name) || !l.lights_objects) continue;
			const at = new THREE.Vector3(...l.position);
			if (!l.direction) {
				const all = gameLight({ color: new THREE.Color(...l.color), intensity: l.intensity * scale ** 2, range: l.range * scale, bulbRadius: l.bulb_radius * scale, reach: 1 });
				const bare = new THREE.PointLight(all.color, all.intensity, all.distance, all.decay);
				bare.position.copy(at.applyMatrix4(this.place3d.matrix));
				this.lights.add(bare);
				continue;
			}
			const to = new THREE.Vector3(...l.direction).add(at);
			const light = this.addLamp(
				{
					at: at.applyMatrix4(this.place3d.matrix).toArray(),
					to: to.applyMatrix4(this.place3d.matrix).toArray(),
					color: l.color,
					intensity: l.intensity,
					range: l.range,
					reach: l.angle / 2,
					bulbRadius: l.bulb_radius,
					shadow: l.casts_shadows,
					near: 0.1,
					picture: (l.texture && this.pictures.get(l.texture)) || null
				},
				scale
			);
			if (l.clip) {
				const [a, b, c] = l.clip.to_box;
				const toBox = new THREE.Matrix4(...a, ...b, ...c, 0, 0, 0, 1);
				toBox.multiply(new THREE.Matrix4().multiplyMatrices(frame, this.place3d.matrix).invert());
				this.boxes.set(light, { toBox, from: l.clip.fade_min, to: l.clip.fade_max });
			}
		}
		// Alike ones after another: three looks every material's program up anew
		// when the next pass has another kind of lamp.
		this.solo.sort((a, b) => kindOf(a) - kindOf(b));
	}

	private addLamp(l: Omit<StageLamp, 'size'> & { bulbRadius: number; near: number; picture: THREE.Texture | null }, scale: number) {
		// A light's range and strength do not follow its parent's scale.
		const light = gameLight({
			color: new THREE.Color(...l.color),
			intensity: l.intensity * scale ** 2,
			range: l.range * scale,
			bulbRadius: l.bulbRadius * scale,
			reach: THREE.MathUtils.degToRad(l.reach)
		});
		light.position.set(...l.at);
		light.target.position.set(...l.to);
		if (l.picture) {
			light.map = l.picture;
			// Nothing nearer than this gets the picture.
			light.shadow.camera.near = 0.01 * scale;
		} else light.penumbra = 0.6;
		if (l.shadow) {
			light.castShadow = true;
			light.shadow.mapSize.setScalar(2048);
			light.shadow.camera.near = l.near * scale;
			light.shadow.bias = -0.001 * l.near;
			softShadow(light, l.bulbRadius * scale);
		}
		if (l.shadow || l.picture) this.solo.push(light);
		this.lights.add(light, light.target);
		return light;
	}

	/**
	 * What the room looks like from where the figure stands, as the light it
	 * gives back: the game's rooms are filled by such a capture too. Taken twice,
	 * so what is lit only by that light counts as well. The figure must be out of `scene`.
	 */
	capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, frame: THREE.Matrix4, scale: number): THREE.Texture {
		for (const { material, color, radiance } of this.glows) {
			material.visible = true;
			material.color.copy(color).multiplyScalar(radiance);
		}
		// All lamps at once here, so those with a picture shine without it and
		// without shadow, and those kept to a box (around the figure) not at all.
		const plain = this.solo.filter((l) => l.map).map((l) => ({ l, map: l.map, casts: l.castShadow }));
		for (const { l } of plain) Object.assign(l, { map: null, castShadow: false, penumbra: 1, visible: !this.boxes.has(l) });
		const pmrem = new THREE.PMREMGenerator(renderer);
		const position = new THREE.Vector3(0, 0, 1.1).applyMatrix4(frame);
		scene.environment = null;
		const camera = new THREE.PerspectiveCamera();
		for (let i = 0; i < 2; i++) {
			this.film.compile(renderer, scene, camera);
			const light = pmrem.fromScene(scene, 0, 0.05 * scale, 40 * scale, { position });
			this.light?.dispose();
			this.light = light;
			scene.environment = light.texture;
		}
		pmrem.dispose();
		for (const { l, map, casts } of plain) Object.assign(l, { map, castShadow: casts, penumbra: 0, visible: true });
		return this.light!.texture;
	}

	/** The glows show alike whatever the exposure; hidden while it is measured (`null`). */
	expose(exposure: number | null) {
		for (const { material, color } of this.glows) {
			material.visible = exposure !== null;
			if (exposure) material.color.copy(color).multiplyScalar(GLOW / exposure);
		}
	}

	/** Draw `scene` to the canvas, with the shine around what is bright. */
	draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
		this.film.draw(renderer, this.stage.bloom, (target) => this.render(renderer, scene, camera, target));
	}

	/** A camera at `o` with the picture's shape and range of `own`. */
	camera(o: StageCamera, own: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
		this.root.updateMatrixWorld();
		const place = this.place3d.matrixWorld;
		const [yaw, pitch] = [o.yaw, o.pitch].map(THREE.MathUtils.degToRad);
		const at = new THREE.Vector3(...o.pos);
		const ahead = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch));
		const to = ahead.add(at).applyMatrix4(place);
		const camera = new THREE.PerspectiveCamera(o.fov, own.aspect, own.near, own.far);
		camera.position.copy(at.applyMatrix4(place));
		camera.up.set(0, 0, 1).transformDirection(place);
		camera.lookAt(to);
		camera.updateMatrixWorld();
		return camera;
	}

	/** The game's exposure for the picture its own 16:9 camera would take of `scene`. */
	meter(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): number {
		const wide = camera.clone();
		wide.aspect = 16 / 9;
		wide.updateProjectionMatrix();
		return meter(renderer, scene, wide, this.stage.place && Infinity, (target) => this.render(renderer, scene, wide, target));
	}

	/** Compile the shaders a frame needs, before it is drawn. */
	compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
		const kinds = new Map(this.solo.map((l) => [kindOf(l), l]));
		this.passes(scene, camera, [...kinds.values()], () => this.film.compile(renderer, scene, camera));
	}

	private render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget) {
		this.passes(scene, camera, this.solo, (first) => this.film.add(renderer, scene, camera, target, first));
	}

	/** `scene` in the lamps' own brightness: once with the room's light and glow, then each of `solo` alone, to be added up. */
	private passes(scene: THREE.Scene, camera: THREE.Camera, solo: THREE.SpotLight[], draw: (first: boolean) => void) {
		const lamps = this.lights.children.filter((l) => l instanceof THREE.Light);
		for (const l of lamps) l.visible = !(this.solo as THREE.Light[]).includes(l);
		draw(true);
		const { environment } = scene;
		const glows = this.glows.map(({ material }) => material.color.clone());
		// Off, not just dark: it takes texture slots that shadow and picture need.
		scene.environment = null;
		for (const { material } of this.glows) material.color.setScalar(0);
		const emitting = new Set<THREE.MeshStandardMaterial>();
		scene.traverseVisible((o) => eachMaterial(o, (m) => m.emissive && Math.max(m.emissive.r, m.emissive.g, m.emissive.b) > 0 && emitting.add(m), true));
		const strengths = [...emitting].map((m) => m.emissiveIntensity);
		for (const m of emitting) m.emissiveIntensity = 0;
		for (const l of lamps) l.visible = false;
		for (const l of solo) {
			l.visible = true;
			clipLight(this.boxes.get(l) ?? null, camera);
			draw(false);
			l.visible = false;
		}
		for (const [i, m] of [...emitting].entries()) m.emissiveIntensity = strengths[i];
		clipLight(null, camera);
		for (const l of lamps) l.visible = true;
		for (const [i, { material }] of this.glows.entries()) material.color.copy(glows[i]);
		scene.environment = environment;
	}

	private dropLights() {
		this.solo.length = 0;
		this.boxes.clear();
		for (const l of [...this.lights.children]) {
			this.lights.remove(l);
			if (l instanceof THREE.SpotLight) l.dispose();
		}
	}

	dispose() {
		this.dropLights();
		this.root.traverse((o) => {
			if (o instanceof THREE.Mesh) {
				o.geometry.dispose();
				for (const m of [o.material].flat()) m.dispose();
			}
		});
		this.light?.dispose();
		this.film.dispose();
	}
}

/** Draws in the lamps' own brightness, spreads some of it as a lens does, and only then exposes. */
class Film {
	private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
	private readonly bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 1, 0.6, 0);
	private readonly output = new OutputPass();

	/** One layer of the picture, smooth-edged. */
	private readonly layer = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
	private readonly sum = new FullScreenQuad(
		new THREE.MeshBasicMaterial({ map: this.layer.texture, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
	);

	/** Compile the shaders one layer of `scene` needs, all side by side: drawing it would wait for one after the other. */
	compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
		renderer.setRenderTarget(this.layer);
		renderer.compile(scene, camera);
		renderer.setRenderTarget(null);
	}

	/** Draw `scene` onto `target`: `first` replaces what is there, the others add to it. */
	add(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget, first: boolean) {
		if (this.layer.width !== target.width || this.layer.height !== target.height) this.layer.setSize(target.width, target.height);
		renderer.setRenderTarget(this.layer);
		renderer.render(scene, camera);
		const { autoClear } = renderer;
		renderer.autoClear = first;
		renderer.setRenderTarget(target);
		this.sum.render(renderer);
		renderer.autoClear = autoClear;
	}

	draw(renderer: THREE.WebGLRenderer, bloom: number, render: (target: THREE.WebGLRenderTarget) => void) {
		const { x, y } = renderer.getDrawingBufferSize(new THREE.Vector2());
		if (this.target.width !== x || this.target.height !== y) {
			this.target.setSize(x, y);
			this.bloom.setSize(x, y);
		}
		render(this.target);
		if (bloom) {
			this.bloom.strength = bloom;
			this.bloom.render(renderer, this.target, this.target, 0, false);
		}
		this.output.renderToScreen = true;
		this.output.render(renderer, this.target, this.target, 0, false);
		renderer.setRenderTarget(null);
	}

	dispose() {
		this.target.dispose();
		this.layer.dispose();
		(this.sum.material as THREE.Material).dispose();
		this.sum.dispose();
		this.bloom.dispose();
		this.output.dispose();
	}
}

/** Lamps of one kind are drawn by the same shaders. */
const kindOf = (l: THREE.SpotLight) => (l.castShadow ? 2 : 0) + (l.map ? 1 : 0);

/** Every material of `root` and what is in it, or of `root` `alone`. */
function eachMaterial(root: THREE.Object3D, use: (m: THREE.MeshStandardMaterial) => unknown, alone = false) {
	const visit = (o: THREE.Object3D) => {
		if (o instanceof THREE.Mesh) for (const m of [o.material].flat()) use(m);
	};
	if (alone) visit(root);
	else root.traverse(visit);
}
