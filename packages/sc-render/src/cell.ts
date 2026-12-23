// One inventory cell, set up the way the game's item window is
// (ui/buildingblocks/inventory/components/item/inventory_panel_item_itemwindow):
// a Y-up UI scene, camera fieldOfView 10 looking along +Z with screen-up -Y,
// the item rotated by defaultOrientation (90,0,0) + its category offset and
// fitted to 70% of the cell's width, height and depth, lit by its category's
// light group (rotated (90,180,0), projectors along local +X).
import * as THREE from 'three';
import type { BoneInfo, ModelInfo, MeshShape, PartLook, SceneItem, SceneMotion, ScenePaletteDecal, ScenePaletteEntry, ScenePart, SubMaterialInfo } from './types';
import { Library, type MotionData, type RenderSource } from './library';
import { GAME_TONE_MAPPING } from './game-light';
import { frameStats, type FrameStats } from './stats';
import { FaceField, faceOffsets, moveVertices } from './face';
import { Gaze, JOINTS, LookPoses, headShare, type Angles } from './gaze';
import { buildMaterial, hairCasters, lightBySurroundings, softEdges } from './materials';
import { StageRoom, type Stage, type StageCamera } from './stage';

/** A tint palette: entries A, B, C and the logo. */
export interface Palette {
	entries: ScenePaletteEntry[];
	decal: ScenePaletteDecal | null;
}

const DEG = Math.PI / 180;
const FOV = 10;
/**
 * The item's share of the cell. The widget data says 70% (ItemModel sizing);
 * measured against in-game cells the PIPS can (upright, shallow, so only this
 * factor matters) fills ~66%, and with 0.66 the JS-400 (depth-limited) lands
 * within ~7%. The extra margin may be the item window's own inset; the depth
 * reference (taken = cell height) is not stated in the data.
 */
const FIT = 0.66;
/** Cryengine Ang3 → matrix Rz·Ry·Rx, which three calls order 'ZYX'. */
const ang3 = (d: [number, number, number]) => new THREE.Euler(d[0] * DEG, d[1] * DEG, d[2] * DEG, 'ZYX');

export type ToneMap = 'agx' | 'neutral' | 'aces' | 'linear' | 'game';

/** How the item is turned and framed; see `Cell.setView`. */
export interface CellView {
	/** Degrees about the vertical, from the inventory's pose. */
	turn: number;
	/** 1 fits the cell. */
	zoom: number;
	/** The view centre's offset, in cell heights. */
	pan: [number, number];
}

/**
 * Calibrated against in-game cells (JS-400, PIPS can): linear tone mapping
 * (the game does not compress highlights like AgX), rig intensity x 2 (2.5
 * while metals were mis-shaded; the Invictus jacket's colour matches at 2),
 * ambient 0.15 (the shadow sides stay dark in game; brightness comes from the
 * key light, not ambient).
 */
export interface CellOptions {
	lightScale: number;
	ambient: number;
	toneMap?: ToneMap;
	/** Extra factor on the rig's rim light (tuning aid). */
	rimScale?: number;
	/**
	 * Strength of a studio environment for reflections: a dark room with one
	 * softbox above and toward the camera. The light groups name `cm_inventory_probe_cm` but
	 * switch it off (and it decodes mostly black with magenta blobs), yet in
	 * game glossy tops shine white (P6-LR) and dark metal shows a sheen on top
	 * (power plants); this stands in for that. Reflection only (no diffuse
	 * irradiance). 2 (Valerie's pick) lifts glossy tops like the P6-LR's
	 * while the JS-400, P4-AR and PIPS keep their colours; the game lights
	 * items brighter still from the front and above, but recognisability
	 * matters more than a 1:1 match. 0 = off.
	 */
	env?: number;
}

const TONE_MAPS: Record<ToneMap, THREE.ToneMapping> = {
	agx: THREE.AgXToneMapping,
	neutral: THREE.NeutralToneMapping,
	aces: THREE.ACESFilmicToneMapping,
	linear: THREE.LinearToneMapping,
	game: GAME_TONE_MAPPING
};

/** What blends on a head, from the skin outwards; all else (a visor) after it. */
const BLEND_ORDER = { onSkin: -3, brows: -2, hair: -1 };

/** A character's colour overrides by item GUID. */
export type Looks = Map<string, PartLook>;

export class Cell {
	readonly renderer: THREE.WebGLRenderer;
	readonly scene = new THREE.Scene();
	readonly camera: THREE.PerspectiveCamera;
	private item: THREE.Object3D | null = null;
	/** Turntable around the item's bounds centre; identity is the game's pose. */
	private turn: THREE.Group | null = null;
	/** The last show's fit (scale and bounds centre), for `keepView`. */
	private frame: { scale: number; centre: THREE.Vector3 } | null = null;
	/** Bumped per `show`; a render that finishes after a newer one started is dropped. */
	private generation = 0;
	private lights: THREE.Object3D[] = [];
	private ambient = new THREE.AmbientLight(0x9aa6b8, 0.05);
	private envMap: THREE.Texture | null = null;
	private shaderErrors: string[] = [];
	private readonly lib: Library;
	/** The shown item's skeleton and what it can play. */
	private rig: CharacterRig | null = null;
	private motions: SceneMotion[] = [];
	/** What `play` asked for: a `SceneMotion.id` or a clip, and one on top; stays over the next `show`. */
	private playing: string | null = null;
	private over: string | null = null;
	private motion: MotionData | null = null;
	/** Whether a character looks at the viewer, and how far it has got with that. */
	private watching = true;
	private gaze = new Gaze();
	/** The shown item without its pose and turn. */
	private model: THREE.Object3D | null = null;
	/** The head has yet to arrive. */
	private turning = false;
	private started = 0;
	/** The moment `hold` stopped at, in seconds. */
	private held: number | null = null;
	private tick = 0;
	/** On screen, as far as the page can tell. */
	private inView = true;
	private readonly watch: IntersectionObserver;
	/** The window is showing, as last heard from the host. */
	private windowShown = true;
	private asking: ReturnType<typeof setTimeout> | undefined;

	/** What stands around the figure instead of an empty cell. */
	private stage: StageRoom | null = null;
	/** The camera `through` looks through instead of the cell's own, and where it stands. */
	private outside: StageCamera | null = null;
	private outer: THREE.PerspectiveCamera | null = null;
	/** The stage's exposure through the cell's own camera. */
	private exposure = 1;
	/** Bumped per `setStage`, as `generation` is per `show`. */
	private stageAsked = 0;
	/** The last show's lighting, and where its model's frame is in the scene, unturned. */
	private shown: { fx: SceneItem; opts: CellOptions; frame: THREE.Matrix4 } | null = null;

	/** Cell width / height; set per item in `show`. */
	aspect = 1;

	/** A cell drawing on `canvas` from `source`; cells on one source share its caches. */
	constructor(
		readonly canvas: HTMLCanvasElement,
		source: RenderSource
	) {
		this.lib = Library.of(source);
		this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
		// Three warns at every draw that counts more textures than a fragment
		// shader may read, but it counts the bones too, which the vertex shader
		// reads. A fragment shader with too many does not link (`onShaderError`).
		const { capabilities } = this.renderer;
		capabilities.maxTextures += capabilities.maxVertexTextures;
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.toneMapping = THREE.LinearToneMapping;
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
		// A patched material that fails to compile just disappears; its errors
		// go into the render log (once per program, on first use).
		this.renderer.debug.onShaderError = (gl, program, vs, fs) => {
			const link = gl.getProgramInfoLog(program)?.trim();
			if (link) this.shaderErrors.push(`shader error (link): ${link}`);
			for (const [stage, sh] of [['vertex', vs], ['fragment', fs]] as const) {
				const info = gl.getShaderInfoLog(sh);
				if (info?.trim()) this.shaderErrors.push(`shader error (${stage}): ${info.trim()}`);
			}
		};
		this.watch = new IntersectionObserver((seen) => {
			this.inView = seen[seen.length - 1].isIntersecting;
			this.run();
		});
		this.watch.observe(canvas);
		this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
		// A cell is 1 unit high; back off until it fills the vertical FOV.
		this.camera.position.set(0, 0, -this.distance);
		this.camera.up.set(0, -1, 0);
		this.camera.lookAt(0, 0, 0);
		this.scene.add(this.ambient);
		const pmrem = new THREE.PMREMGenerator(this.renderer);
		this.envMap = pmrem.fromEquirectangular(studioEnvironment()).texture;
		pmrem.dispose();
	}

	/**
	 * Size the drawing buffer to the canvas's `width` x `height` CSS pixels,
	 * at `ratio` pixels each. The canvas may have any shape: the cell stays
	 * whole in it (see `fit`).
	 */
	resize(width: number, height: number, ratio = window.devicePixelRatio) {
		if (width < 1 || height < 1) return;
		this.renderer.setPixelRatio(ratio);
		this.renderer.setSize(width, height, false);
		this.camera.aspect = width / height;
		this.applyView();
	}

	/**
	 * The cell as its inventory slot shows it: the game's pose and fit, no
	 * turn, zoom or pan, `height` pixels high and as wide as the cell's aspect.
	 * On a stage, that is part of it. A character stands still and looks
	 * ahead. Drawn into a copy, so the view on the canvas is untouched.
	 */
	capture(height: number): HTMLCanvasElement {
		const width = Math.max(1, Math.round(height * this.aspect));
		height = Math.max(1, Math.round(height));
		const size = this.renderer.getSize(new THREE.Vector2());
		const ratio = this.renderer.getPixelRatio();
		const turn = this.turn?.quaternion.clone();
		const view = { zoom: this.zoom, pan: this.pan.clone() };
		const { outside } = this;
		this.outside = null;
		if (outside && this.stage) this.expose(this.exposure);
		this.rig?.move(null);
		this.renderer.setPixelRatio(1);
		this.renderer.setSize(width, height, false);
		this.camera.aspect = width / height;
		this.turn?.quaternion.identity();
		this.zoom = 1;
		this.pan.set(0, 0);
		this.placeCamera();
		this.render();
		const out = document.createElement('canvas');
		out.width = width;
		out.height = height;
		out.getContext('2d')!.drawImage(this.canvas, 0, 0);
		this.renderer.setPixelRatio(ratio);
		this.renderer.setSize(size.x, size.y, false);
		this.camera.aspect = size.x / size.y;
		if (turn) this.turn!.quaternion.copy(turn);
		this.zoom = view.zoom;
		this.pan.copy(view.pan);
		if (outside) this.through(outside);
		else this.applyView();
		return out;
	}

	/**
	 * Draw `fx`. With `keepView`, the previous item's fit and rotation stay
	 * (the same character with parts hidden or shown does not jump).
	 */
	async show(
		fx: SceneItem,
		opts: CellOptions,
		keepView = false,
		looks: Looks = new Map(),
		/** The standing pose; by default for characters (a bare `.chr` root, no geometry of its own). */
		pose?: boolean
	): Promise<string[]> {
		const log: string[] = [];
		const generation = ++this.generation;

		this.aspect = fx.aspect;
		for (const n of fx.notes) log.push(`note: ${n}`);
		const rig = new CharacterRig(this.lib, fx.root);
		const character = !!fx.root.skeleton?.toLowerCase().endsWith('.chr') && fx.root.pieces.length === 0;
		await rig.init(pose ?? character, fx.clip);
		for (const n of rig.notes) log.push(`pose: ${n}`);
		if (fx.look) await rig.look(fx.look).catch((e: unknown) => log.push(`look ${fx.look}: ${e}`));
		const model = await buildItem(this.lib, fx.root, log, 0, rig, looks, new Map());
		const [wanted, wantedOver] = [this.playing, this.over];
		const motion = await this.motionFor(rig, fx.motions).catch((e: unknown) => {
			log.push(`motion ${this.playing}: ${e}`);
			return null;
		});

		// Pose: defaultOrientation (90,0,0) + category offset, about the bounds centre.
		const rot = new THREE.Group();
		rot.rotation.copy(ang3([90 + fx.offset[0], fx.offset[1], fx.offset[2]]));
		rot.add(model);
		// Viewing elevation: turns the posed item about the screen's horizontal
		// axis, i.e. the camera looks from above without the item leaning.
		const view = new THREE.Group();
		view.rotation.x = fx.elevation * DEG;
		view.add(rot);
		const pivot = new THREE.Group();
		pivot.add(view);
		pivot.updateMatrixWorld(true);
		const box = visibleBounds(pivot);
		const size = box.getSize(new THREE.Vector3());
		const centre = box.getCenter(new THREE.Vector3());
		// ItemModel sizing: a share of the cell's width, height and depth (depth = height).
		let s = FIT * Math.min(this.aspect / size.x, 1 / size.y, 1 / size.z);
		if (keepView && this.frame) {
			s = this.frame.scale;
			centre.copy(this.frame.centre);
		} else {
			this.frame = { scale: s, centre: centre.clone() };
		}
		rot.rotation.set(0, 0, 0);
		pivot.updateMatrixWorld(true);
		const local = visibleBounds(pivot).getSize(new THREE.Vector3());
		rot.rotation.copy(ang3([90 + fx.offset[0], fx.offset[1], fx.offset[2]]));
		const f = (v: THREE.Vector3) => `${v.x.toFixed(3)} ${v.y.toFixed(3)} ${v.z.toFixed(3)}`;
		log.push(`extents rotated ${f(size)} | unrotated ${f(local)} | scale ${s.toFixed(4)}`);
		pivot.scale.setScalar(s);
		pivot.position.copy(centre).multiplyScalar(-s);
		pivot.traverse((o) => {
			const mesh = o as THREE.Mesh;
			if (!mesh.isMesh) return;
			// Glass and other see-through surfaces cast no shadow.
			mesh.castShadow = !(mesh.material as THREE.Material).userData.noShadow || !!mesh.customDepthMaterial;
			mesh.receiveShadow = true;
		});
		if (generation !== this.generation) {
			log.push('superseded by a newer render');
			return log;
		}
		if (this.item) {
			this.scene.remove(this.item);
			// Its shapes and bones are its own; its textures are the library's.
			this.item.traverse((o) => {
				const mesh = o as THREE.SkinnedMesh;
				if (mesh.isMesh) mesh.geometry.dispose();
				if (mesh.isSkinnedMesh) mesh.skeleton.dispose();
			});
		}
		// Measured standing still; from here on it may move.
		this.rig = rig;
		this.motions = fx.motions;
		this.motion = motion;
		this.model = model;
		// A stage faces the camera, however the figure is turned to it.
		const frame = new THREE.Matrix4().makeRotationFromEuler(ang3([90, 0, 0]));
		view.updateWorldMatrix(true, false);
		this.shown = { fx, opts, frame: frame.premultiply(view.matrixWorld) };
		// The pivot puts the bounds centre at the origin, so the turntable
		// turns the item in place.
		const turn = new THREE.Group();
		if (keepView && this.turn) turn.quaternion.copy(this.turn.quaternion);
		turn.add(pivot);
		this.turn = turn;
		this.item = turn;
		this.scene.add(turn);
		if (!keepView) {
			this.zoom = 1;
			this.pan.set(0, 0);
		}
		// The cell's aspect may have changed the fit.
		this.placeCamera();
		// Another one looks up at once, not first ahead.
		this.pose(Infinity);

		this.setLights(fx, opts);
		this.follow();
		// Asked for something else while this one was loading.
		if (wanted !== this.playing || wantedOver !== this.over) await this.play(this.playing, this.over);
		log.push(...this.shaderErrors.splice(0));
		return log;
	}

	/**
	 * Play one of the shown item's motions (`SceneItem.motions`, by id, or any
	 * `.caf` for its skeleton, by path) over and over, or `null` to stand
	 * still again. `over` is a `.caf` laid on top for the upper body, in
	 * place of the motion's own. The next `show` goes on with it. Frames are drawn only while the canvas is on screen and its window
	 * shows (`RenderSource.shown`). Rejects if it cannot be read.
	 */
	async play(id: string | null, over: string | null = null): Promise<void> {
		if (id !== this.playing || over !== this.over) this.started = performance.now();
		this.playing = id;
		this.over = over;
		const { rig, motions } = this;
		if (!rig) return;
		const motion = await this.motionFor(rig, motions);
		if (rig !== this.rig || id !== this.playing || over !== this.over) return;
		this.motion = motion;
		this.follow();
	}

	/**
	 * Whether a character (`SceneItem.look`) looks at the viewer, as in the
	 * game's character creator: head and eyes follow however the figure is
	 * turned, until that is over its shoulder. On from the start.
	 */
	lookAtViewer(on: boolean) {
		if (on === this.watching) return;
		this.watching = on;
		this.follow();
	}

	/**
	 * Stop at `seconds` into the motion, the head where it is going, until
	 * `null` plays on from there. Stays over the next `show`. Then nothing
	 * draws by itself, and the same calls give the same picture: for frames of
	 * a clip, and for pictures to compare.
	 */
	hold(seconds: number | null) {
		if (seconds === null && this.held !== null) this.started = performance.now() - this.held * 1000;
		this.held = seconds;
		this.follow();
	}

	/** The figure as it is now, its head `step` seconds further towards the viewer. */
	private pose(step: number) {
		const { rig, model, gaze } = this;
		if (!rig || !model) return;
		if (this.held !== null) step = Infinity;
		model.updateWorldMatrix(true, false);
		const viewer = this.watching ? model.worldToLocal((this.outer ?? this.camera).position.clone()) : null;
		this.turning = !rig.move(this.motion, this.seconds(), { gaze, viewer, step });
	}

	/** The viewer or the figure has turned: let the head follow. */
	private follow() {
		this.pose(0);
		this.render();
		this.run();
	}

	private async motionFor(rig: CharacterRig, motions: SceneMotion[]): Promise<MotionData | null> {
		const id = this.playing;
		const known = motions.find((m) => m.id === id);
		const clip = known?.clip ?? (id?.endsWith('.caf') ? id : undefined);
		return clip ? rig.motion(clip, this.over ?? known?.over ?? null) : null;
	}

	private seconds(): number {
		return this.held ?? (performance.now() - this.started) / 1000;
	}

	/** Draw frame after frame for as long as something moves in view. */
	private run() {
		// A held pose has one frame, and that is drawn already.
		const moves = this.held === null && (this.turning || (!!this.motion && this.motion.frames > 1));
		if (!moves || !this.inView) {
			clearTimeout(this.asking);
			this.asking = undefined;
			this.windowShown = true;
		} else this.asking ??= setTimeout(() => this.askShown(), 1000);
		if (!moves || !this.inView || !this.windowShown) {
			cancelAnimationFrame(this.tick);
			this.tick = 0;
			return;
		}
		if (this.tick) return;
		let last = 0;
		const step = (now: number) => {
			this.tick = requestAnimationFrame(step);
			// No more than 60 a second, on any screen.
			if (now - last < 15) return;
			// A frame long overdue does not make the head jump.
			this.pose(last ? Math.min((now - last) / 1000, 0.1) : 0);
			last = now;
			this.render();
			if (!this.turning) this.run();
		};
		this.tick = requestAnimationFrame(step);
	}

	/** Ask the host once a second whether the window shows, for as long as something plays. */
	private async askShown() {
		const { shown } = this.lib.source;
		if (!shown) return;
		const timer = this.asking;
		// A host that cannot tell counts as showing.
		const now = await shown().catch(() => true);
		// Stopped, or started anew, while asking.
		if (timer !== this.asking) return;
		this.asking = undefined;
		this.windowShown = now;
		this.run();
	}

	/**
	 * Stand the figure on `stage` (one of `STAGES`), lit by its lamps, or with
	 * `null` in the plain cell and the inventory's light. Stays over the next
	 * `show`. There the figure turns only about the vertical. Resolves with a
	 * log of what was drawn.
	 */
	async setStage(stage: Stage | null): Promise<string[]> {
		const asked = ++this.stageAsked;
		const log: string[] = [];
		const room = stage && (await StageRoom.build(this.lib, stage, log));
		if (asked !== this.stageAsked) {
			room?.dispose();
			return log;
		}
		this.dropStage();
		this.stage = room;
		if (room) this.scene.add(room.root);
		// The stage's soft shadow reads plain depths.
		this.renderer.shadowMap.type = room ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
		this.scene.background = room ? new THREE.Color(0) : null;
		this.camera.fov = stage?.fov ?? FOV;
		this.turn?.quaternion.identity();
		if (this.shown) this.setLights(this.shown.fx, this.shown.opts);
		this.applyView();
		log.push(...this.shaderErrors.splice(0));
		return log;
	}

	private dropStage() {
		if (!this.stage) return;
		this.scene.remove(this.stage.root);
		this.stage.dispose();
		this.stage = null;
	}

	setLights(fx: SceneItem, opts: CellOptions) {
		for (const group of this.lights) {
			this.scene.remove(group);
			// Their shadow maps are not freed with them.
			group.traverse((l) => l instanceof THREE.SpotLight && l.dispose());
		}
		this.lights = [];
		if (this.stage && this.shown) {
			const { frame } = this.shown;
			const { bounce } = this.stage.stage;
			const scale = frame.getMaxScaleOnAxis();
			this.stage.place(frame, scale, !!fx.clip?.toLowerCase().includes('female'));
			this.lightAround(0, 1, 'game');
			this.scene.environmentRotation.set(0, 0, 0);
			lightBySurroundings(true);
			this.scene.environment = null;
			if (bounce) {
				if (this.item) this.item.visible = false;
				this.scene.environment = this.stage.capture(this.renderer, this.scene, frame, scale);
				if (this.item) this.item.visible = true;
			}
			this.scene.environmentIntensity = bounce;
			// Measured once per show: a turn or a step must not make it flicker.
			this.applyView();
			this.exposure = this.meter(this.camera);
			this.expose(this.outer ? this.meter(this.outer) : this.exposure);
			return;
		}
		const group = new THREE.Group();
		group.rotation.copy(ang3([90, 180, 0]));
		// One shadow map at most, from the strongest caster: each costs a
		// sampler, and LayerBlend needs 13 of the 16 (see materials.ts).
		const caster = fx.rig.filter((l) => l.casts_shadows).sort((a, b) => b.intensity - a.intensity)[0];
		for (const l of fx.rig) {
			const spot = new THREE.SpotLight(
				new THREE.Color(...l.color),
				l.intensity * opts.lightScale * (l.name === 'rim' ? (opts.rimScale ?? 1) : 1),
				l.radius,
				(l.fov / 2) * DEG,
				0.75,
				2
			);
			const holder = new THREE.Object3D();
			holder.position.set(...l.pos);
			holder.rotation.copy(ang3(l.rot));
			holder.add(spot);
			spot.position.set(0, 0, 0);
			spot.target.position.set(1, 0, 0);
			holder.add(spot.target);
			spot.castShadow = l === caster;
			spot.shadow.mapSize.set(2048, 2048);
			spot.shadow.bias = -0.0005;
			group.add(holder);
		}
		this.scene.add(group);
		this.lights.push(group);
		this.lightAround(opts.ambient, opts.env ?? 0, opts.toneMap ?? 'linear');
		this.renderer.toneMappingExposure = 1;
	}

	/** The stage's exposure for what `camera` sees. */
	private meter(camera: THREE.PerspectiveCamera): number {
		const stage = this.stage!;
		stage.expose(null);
		return stage.meter(this.renderer, this.scene, camera) * 2 ** stage.stage.stops;
	}

	private expose(exposure: number) {
		this.renderer.toneMappingExposure = exposure;
		this.stage?.expose(exposure);
	}

	/**
	 * Look at the stage through a camera of your own, as a screenshot from the
	 * game was taken, or with `null` through the cell's again. Turn, zoom and
	 * pan keep working on the cell's. Stays over the next `show` and `setStage`;
	 * without a stage it does nothing.
	 */
	through(camera: StageCamera | null) {
		this.outside = camera;
		this.placeCamera();
		this.pose(0);
		if (this.stage && this.shown) this.expose(this.outer ? this.meter(this.outer) : this.exposure);
		this.render();
		this.run();
	}

	private lightAround(ambient: number, env: number, toneMap: ToneMap) {
		this.ambient.intensity = ambient;
		this.scene.environment = env ? this.envMap : null;
		// The cell's up is -Y (camera.up); turn the studio so its ceiling is above the item.
		this.scene.environmentRotation.set(Math.PI, 0, 0);
		this.scene.environmentIntensity = env;
		this.renderer.toneMapping = TONE_MAPS[toneMap];
	}

	/**
	 * Turn the item by a pointer drag of `dx`, `dy` pixels: right turns its
	 * front to the right (about the screen's vertical), down tips it towards
	 * the bottom, except on a stage, where it stands on the floor. The light
	 * rig stays put.
	 */
	rotate(dx: number, dy: number) {
		if (!this.turn) return;
		if (this.stage) dy = 0;
		const perPixel = Math.PI / this.canvas.clientHeight;
		this.camera.updateMatrixWorld();
		const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
		const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
		const q = new THREE.Quaternion()
			.setFromAxisAngle(up, dx * perPixel)
			.multiply(new THREE.Quaternion().setFromAxisAngle(right, dy * perPixel));
		this.turn.quaternion.premultiply(q);
		this.follow();
	}

	/** Back to the game's pose. */
	resetRotation() {
		if (!this.turn) return;
		this.turn.quaternion.identity();
		this.follow();
	}

	/** Magnification (1 = the item fits the cell) and the view centre's offset
	 * in the item plane, in cell units (the cell is 1 high). */
	private zoom = 1;
	private pan = new THREE.Vector2();

	/**
	 * The camera zoom that keeps the whole cell in view: the cell is 1 high
	 * and fills the canvas height unless the canvas is narrower than the cell,
	 * then its width fills the canvas width.
	 */
	private get fit(): number {
		return Math.min(1, this.camera.aspect / this.aspect);
	}

	/**
	 * Zoom by `factor` keeping the point under the canvas pixel (`x`, `y`)
	 * where it is, so the wheel zooms towards the cursor.
	 */
	zoomAt(factor: number, x: number, y: number) {
		const next = THREE.MathUtils.clamp(this.zoom * factor, 1, 16);
		const at = this.planeOffset(x, y);
		// The plane point under the cursor before and after must agree.
		this.pan.addScaledVector(at, 1 / this.zoom - 1 / next);
		this.zoom = next;
		if (next === 1) this.pan.set(0, 0);
		this.applyView();
	}

	/** Move the view by a pointer drag of `dx`, `dy` pixels (the item follows). */
	panBy(dx: number, dy: number) {
		const perPixel = 1 / (this.canvas.clientHeight * this.zoom * this.fit);
		this.pan.x -= dx * perPixel;
		this.pan.y += dy * perPixel;
		this.applyView();
	}

	/** Turn, zoom and pan to exact values, as by hand; what is left out stays. */
	setView({ turn, zoom, pan }: Partial<CellView>) {
		if (turn !== undefined && this.turn) {
			this.camera.updateMatrixWorld();
			const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
			this.turn.quaternion.setFromAxisAngle(up, turn * DEG);
		}
		if (zoom !== undefined) this.zoom = zoom;
		if (pan) this.pan.set(...pan);
		this.applyView();
	}

	/** Back to the whole item: rotation, zoom and pan. */
	resetView() {
		this.zoom = 1;
		this.pan.set(0, 0);
		this.applyView();
		this.resetRotation();
	}

	/** A canvas pixel's offset from the centre, in cell units at zoom 1. */
	private planeOffset(x: number, y: number): THREE.Vector2 {
		const h = this.canvas.clientHeight * this.fit;
		return new THREE.Vector2((x - this.canvas.clientWidth / 2) / h, -(y - this.canvas.clientHeight / 2) / h);
	}

	/** How far off the camera stands for a cell to fill its field of view. */
	private get distance(): number {
		return 0.5 / Math.tan((this.camera.fov / 2) * DEG);
	}

	private applyView() {
		this.placeCamera();
		this.follow();
	}

	private placeCamera() {
		this.camera.zoom = this.zoom * this.fit;
		this.camera.updateProjectionMatrix();
		const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
		const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
		this.camera.position
			.set(0, 0, -this.distance)
			.addScaledVector(right, this.pan.x)
			.addScaledVector(up, this.pan.y);
		this.camera.updateMatrixWorld();
		this.outer = this.outside && (this.stage?.camera(this.outside, this.camera) ?? null);
	}

	/** Free the WebGL context (a page leaving must call this; contexts are few). */
	dispose() {
		this.watch.disconnect();
		this.motion = null;
		this.turning = false;
		this.run();
		this.generation++;
		this.stageAsked++;
		this.dropStage();
		this.renderer.dispose();
		this.renderer.forceContextLoss();
	}

	/** Draw a frame and count what it costs. */
	stats(): FrameStats {
		return frameStats(this.renderer, () => this.render());
	}

	render() {
		lightBySurroundings(!!this.stage);
		if (this.stage) this.stage.draw(this.renderer, this.scene, this.outer ?? this.camera);
		else this.renderer.render(this.scene, this.camera);
	}
}

/**
 * Equirectangular studio for reflections: a dark room, a little brighter
 * above, with one large softbox up and toward the camera. Glossy surfaces
 * show a defined highlight (the white blocks on the game's P6-LR icon) and
 * keep their colour elsewhere. The room stays dark: the game's inventory has
 * no reflection probe, and a grey room laid a grey film over every surface
 * (black parts of the Black Cherry multitool never got below 31/255); an
 * all-bright sky washed mirror-glossy paint out to white. +Y is up and +Z
 * points at the camera (the cell turns it).
 */
function studioEnvironment(): THREE.DataTexture {
	const w = 128;
	const h = 64;
	const data = new Float32Array(w * h * 4);
	const box = new THREE.Vector3(0, Math.sin(40 * DEG), Math.cos(40 * DEG));
	const dir = new THREE.Vector3();
	for (let y = 0; y < h; y++) {
		// A DataTexture's row 0 is v = 0, which three's equirect lookup puts at -Y.
		const elev = (((y + 0.5) / h) * 180 - 90) * DEG;
		for (let x = 0; x < w; x++) {
			const az = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
			dir.set(Math.cos(elev) * Math.cos(az), Math.sin(elev), Math.cos(elev) * Math.sin(az));
			const room = 0.02 + 0.08 * THREE.MathUtils.smoothstep(elev / DEG, -30, 60);
			const angle = dir.angleTo(box) / DEG;
			const softbox = 2 * (1 - THREE.MathUtils.smoothstep(angle, 22, 32));
			const v = room + softbox;
			data.set([v, v, v, 1], (y * w + x) * 4);
		}
	}
	const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
	tex.mapping = THREE.EquirectangularReflectionMapping;
	tex.needsUpdate = true;
	return tex;
}

/**
 * Bounds of the triangles that draw, in world space. Every submesh shares the
 * file's whole vertex buffer, so three's own bounding boxes would include
 * other nodes' and proxies' vertices; walk the indices instead.
 */
function visibleBounds(root: THREE.Object3D): THREE.Box3 {
	const box = new THREE.Box3();
	const v = new THREE.Vector3();
	root.updateMatrixWorld(true);
	root.traverse((o) => {
		const mesh = o as THREE.Mesh;
		if (!mesh.isMesh || !mesh.visible) return;
		const pos = mesh.geometry.getAttribute('position');
		const idx = mesh.geometry.getIndex();
		if (!idx) return;
		const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? (mesh as THREE.SkinnedMesh) : null;
		for (let i = 0; i < idx.count; i++) {
			// A skinned vertex counts where the pose put it.
			if (skinned) skinned.getVertexPosition(idx.getX(i), v);
			else v.fromBufferAttribute(pos, idx.getX(i));
			box.expandByPoint(v.applyMatrix4(mesh.matrixWorld));
		}
	});
	return box;
}

const IDENTITY_SCALE = new THREE.Vector3(1, 1, 1);
const boneMatrix = (b: BoneInfo) =>
	new THREE.Matrix4().compose(new THREE.Vector3(...b.position), new THREE.Quaternion(...b.rotation), IDENTITY_SCALE);

/**
 * A character's skeleton: the actor's `.chr` plus the bones worn skins add
 * (a skin may carry joints the base lacks, which the engine merges in: the
 * Novikov undersuit's skin brings `magazine_attach_1_override` and friends
 * that its armor core's ports name). Each bone has its bind matrix and, when
 * posing, a posed one (model space); an added bone follows its parent.
 * Skins load on first need.
 */
class CharacterRig {
	private readonly skins: string[] = [];
	/** Base skeleton by lower-case name: bind matrix and parent name. */
	private readonly base = new Map<string, { bind: THREE.Matrix4; parent: string | null }>();
	private readonly posedBase = new Map<string, THREE.Matrix4>();
	private readonly posedExtra = new Map<string, Promise<THREE.Matrix4 | null>>();
	/** The base bone an added one hangs from, over any others between them. */
	private readonly carrier = new Map<string, string>();
	/** The base bones in the skeleton's order, as a motion has them. */
	private order: string[] = [];
	/** What moves with a base bone: `to` is that bone times `offset`. */
	private followers: { bone: string; offset: THREE.Matrix4 | null; to: THREE.Matrix4; eye: boolean }[] = [];
	/** How it turns its head; `null` when it cannot. */
	private looks: LookPoses | null = null;
	/** The neck or head joint each bone hangs from, itself included. */
	private readonly onNeck = new Map<string, (typeof JOINTS)[number]>();
	/** Where the head faces over a whole motion (`null`: the still pose). */
	private readonly facing = new Map<MotionData | null, Angles>();
	/** Skinned meshes bind to the posed skeleton (character renders only). */
	posing = false;
	/** What the pose did, for the render log. */
	notes: string[] = [];

	constructor(
		private readonly lib: Library,
		private readonly root: ScenePart
	) {
		const walk = (p: ScenePart) => {
			for (const piece of p.pieces) if (piece.geometry.toLowerCase().endsWith('.skin')) this.skins.push(piece.geometry);
			for (const a of p.attachments) walk(a.part);
		};
		walk(root);
	}

	/** Load the base skeleton and, with `pose`, stand it up: as in `clip`, else by hand. */
	async init(pose: boolean, clip: string | null = null) {
		const chr = this.root.skeleton;
		if (!pose || !chr?.toLowerCase().endsWith('.chr')) return;
		const bones = await this.lib.skeleton(chr);
		if (!bones.length) return;
		this.order = bones.map((b) => b.name.toLowerCase());
		for (const b of bones) {
			const parent = b.parent != null ? bones[b.parent]?.name.toLowerCase() ?? null : null;
			this.base.set(b.name.toLowerCase(), { bind: boneMatrix(b), parent });
			this.posedBase.set(b.name.toLowerCase(), boneMatrix(b));
		}
		const stand = clip
			? await this.lib.source.pose?.(chr, clip).catch((e: unknown) => {
					this.notes.push(`${clip}: ${e}`);
					return undefined;
				})
			: undefined;
		if (stand?.length) {
			for (const b of stand) this.posedBase.set(b.name.toLowerCase(), boneMatrix(b));
			this.notes.push(clip!);
		} else this.notes.push(...standingPose(this.base, this.posedBase));
		this.posing = true;
	}

	/** Let it turn its head by the poses of `SceneItem.look`. */
	async look(path: string) {
		const chr = this.root.skeleton;
		const chest = this.base.get(JOINTS[0])?.parent ?? null;
		const poses = this.posing && chr ? await this.lib.lookPoses(chr, path) : null;
		if (!poses || !LookPoses.fits(poses, this.order, chest)) return;
		for (const name of this.order) {
			for (let at: string | null = name; at; at = this.base.get(at)?.parent ?? null) {
				const joint = JOINTS.find((j) => j === at);
				if (!joint) continue;
				this.onNeck.set(name, joint);
				break;
			}
		}
		const rest = (bone: string) => new THREE.Quaternion().setFromRotationMatrix(this.base.get(bone)!.bind);
		this.looks = new LookPoses(poses, this.order, rest, chest);
	}

	/** A clip on this skeleton; `null` when nothing here can move. */
	async motion(clip: string, over: string | null = null): Promise<MotionData | null> {
		const chr = this.root.skeleton;
		return this.posing && chr ? this.lib.motion(chr, clip, over) : null;
	}

	skinBones(skin: string): Promise<BoneInfo[]> {
		return this.lib.skeleton(skin);
	}

	/** A bone the base lacks, from the first worn skin that has it. */
	async find(name: string): Promise<BoneInfo | undefined> {
		for (const skin of this.skins) {
			const hit = (await this.skinBones(skin)).find((b) => b.name.toLowerCase() === name);
			if (hit) return hit;
		}
		return undefined;
	}

	/**
	 * Where a bone is before posing: the base skeleton's word, else the first
	 * worn skin's that has it. A skin's own copy may differ (the female heads'
	 * trapezius bones, by 1 cm and a half turn), but its vertices are authored
	 * to meet the others' on the shared skeleton: binding to the skin's copy
	 * tore the neck from the body by up to 2 cm.
	 */
	async rest(name: string): Promise<THREE.Matrix4 | null> {
		const key = name.toLowerCase();
		const base = this.base.get(key);
		if (base) return base.bind.clone();
		const added = await this.find(key);
		return added ? boneMatrix(added) : null;
	}

	/**
	 * Put `to` where the bone `name` is, and keep it there as the character
	 * moves; `false` for an unknown bone.
	 */
	async follow(name: string, to: THREE.Matrix4): Promise<boolean> {
		const key = name.toLowerCase();
		const at = await this.posed(key);
		if (!at) return false;
		to.copy(at);
		const bone = this.posedBase.has(key) ? key : this.carrier.get(key);
		const eye = /^facial_.*_eyeball$/.test(key);
		if (bone) this.followers.push({ bone, offset: bone === key ? null : this.posedBase.get(bone)!.clone().invert().multiply(at), to, eye });
		return true;
	}

	/**
	 * Move everything that follows a bone to `seconds` into `motion` (which
	 * repeats), or back to the still pose. With `look` the head goes on towards
	 * a viewer there (`viewer`, model space; `null` for straight ahead) for
	 * `step` seconds. Returns whether the head has arrived.
	 */
	move(motion: MotionData | null, seconds = 0, look?: { gaze: Gaze; viewer: THREE.Vector3 | null; step: number }): boolean {
		const moved = new Map<string, THREE.Matrix4>();
		const { looks } = this;
		if (motion && motion.bones === this.order.length) {
			// The last frame is the first again.
			const steps = Math.max(1, motion.frames - 1);
			const at = (((seconds * motion.fps) % steps) + steps) % steps;
			const frame = Math.floor(at);
			const from = frame * motion.bones * 7;
			const to = Math.min(frame + 1, motion.frames - 1) * motion.bones * 7;
			const [p, q] = [new THREE.Vector3(), new THREE.Vector3()];
			const [r, s] = [new THREE.Quaternion(), new THREE.Quaternion()];
			const used = new Set(this.followers.map((f) => f.bone));
			if (looks) for (const bone of [looks.chest, ...JOINTS]) used.add(bone);
			this.order.forEach((bone, i) => {
				if (!used.has(bone)) return;
				p.fromArray(motion.data, from + i * 7).lerp(q.fromArray(motion.data, to + i * 7), at - frame);
				r.fromArray(motion.data, from + i * 7 + 3).slerp(s.fromArray(motion.data, to + i * 7 + 3), at - frame);
				moved.set(bone, new THREE.Matrix4().compose(p, r, IDENTITY_SCALE));
			});
		}
		const at = (bone: string) => moved.get(bone) ?? this.posedBase.get(bone)!;
		let arrived = true;
		let eyes = 0;
		if (looks && look) {
			let target: Angles | null = null;
			let by: Angles | null = null;
			if (look.viewer) {
				const chest = new THREE.Quaternion().setFromRotationMatrix(at(looks.chest));
				target = looks.angles(chest, look.viewer.clone().sub(new THREE.Vector3().setFromMatrixPosition(at('head'))));
				// From where the motion has the head on the whole, so its nods stay nods.
				const facing = this.facingIn(looks, motion);
				by = headShare({ yaw: target.yaw - facing.yaw, pitch: target.pitch - facing.pitch });
			}
			arrived = look.gaze.follow(by, target, look.step);
			eyes = look.gaze.eyes;
			if (look.gaze.head.yaw || look.gaze.head.pitch) {
				const turned = looks.turn(at, look.gaze.head);
				const by = new Map(JOINTS.map((j) => [j, turned[j].clone().multiply(at(j).clone().invert())]));
				for (const bone of new Set(this.followers.map((f) => f.bone).concat('head'))) {
					const joint = this.onNeck.get(bone);
					// The joints themselves too, once nothing asks for them any more.
					if (joint) moved.set(bone, by.get(joint)!.clone().multiply(at(bone)));
				}
			}
		}
		for (const f of this.followers) {
			f.to.copy(at(f.bone));
			if (f.offset) f.to.multiply(f.offset);
			if (f.eye && eyes && looks && look?.viewer) f.to.premultiply(looks.eye(at('head'), new THREE.Vector3().setFromMatrixPosition(f.to), look.viewer, eyes));
		}
		return arrived;
	}

	/** Where the head faces on average over a motion, or in the still pose. */
	private facingIn(looks: LookPoses, motion: MotionData | null): Angles {
		const known = this.facing.get(motion);
		if (known) return known;
		const sum = { yaw: 0, pitch: 0 };
		const [chest, head] = [looks.chest, 'head'].map((b) => this.order.indexOf(b));
		const moves = motion && motion.bones === this.order.length ? motion : null;
		const frames = moves?.frames ?? 1;
		for (let i = 0; i < frames; i++) {
			const at = (bone: number) =>
				moves
					? new THREE.Quaternion().fromArray(moves.data, (i * moves.bones + bone) * 7 + 3)
					: new THREE.Quaternion().setFromRotationMatrix(this.posedBase.get(this.order[bone])!);
			const { yaw, pitch } = looks.direction(at(chest), at(head));
			sum.yaw += yaw / frames;
			sum.pitch += pitch / frames;
		}
		// Only the one that plays and the still pose come back.
		this.facing.clear();
		this.facing.set(motion, sum);
		return sum;
	}

	/** The posed model-space matrix of a bone (base or added); `null` if unknown. */
	posed(name: string): Promise<THREE.Matrix4 | null> {
		return this.posedChain(name.toLowerCase(), new Set());
	}

	/** `seen`: the added bones on the way here; skins that disagree about a
	 * bone's parent must not make the walk (or its promises) go round. */
	private posedChain(key: string, seen: Set<string>): Promise<THREE.Matrix4 | null> {
		const base = this.posedBase.get(key);
		if (base) return Promise.resolve(base);
		const cached = this.posedExtra.get(key);
		if (cached) return cached;
		const hit = this.posedAdded(key, new Set([...seen, key]));
		this.posedExtra.set(key, hit);
		return hit;
	}

	private async posedAdded(key: string, seen: Set<string>): Promise<THREE.Matrix4 | null> {
		for (const skin of this.skins) {
			const bones = await this.skinBones(skin);
			const b = bones.find((x) => x.name.toLowerCase() === key);
			if (!b) continue;
			const parent = b.parent != null ? bones[b.parent] : undefined;
			const parentKey = parent?.name.toLowerCase();
			if (!parent || !parentKey || seen.has(parentKey)) return boneMatrix(b);
			const parentPosed = this.posedBase.get(parentKey) ?? (await this.posedChain(parentKey, seen));
			if (!parentPosed) return boneMatrix(b);
			const carrier = this.posedBase.has(parentKey) ? parentKey : this.carrier.get(parentKey);
			if (carrier) this.carrier.set(key, carrier);
			// Keep its bind offset from where the parent rests.
			const local = ((await this.rest(parentKey)) ?? boneMatrix(parent)).invert().multiply(boneMatrix(b));
			return parentPosed.clone().multiply(local);
		}
		return null;
	}
}

/**
 * A relaxed standing pose from the A-pose bind: the upper arms hang a little
 * away from the body, rolled so the elbows bend forward, and the elbows open
 * to a slight bend (the bind already bends them by about 40 degrees).
 * Rotations are in model space about each joint and carry the bone's whole
 * subtree. Returns what it did, for the log.
 */
function standingPose(
	base: Map<string, { bind: THREE.Matrix4; parent: string | null }>,
	posed: Map<string, THREE.Matrix4>
): string[] {
	const notes: string[] = [];
	const children = new Map<string, string[]>();
	for (const [name, b] of base) if (b.parent) children.set(b.parent, [...(children.get(b.parent) ?? []), name]);
	const position = (name: string) => new THREE.Vector3().setFromMatrixPosition(posed.get(name)!);
	const dir = (from: string, to: string) => position(to).sub(position(from)).normalize();
	const rotateSubtree = (name: string, q: THREE.Quaternion) => {
		const pivot = position(name);
		const m = new THREE.Matrix4()
			.makeTranslation(pivot.x, pivot.y, pivot.z)
			.multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
			.multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
		const stack = [name];
		while (stack.length) {
			const n = stack.pop()!;
			posed.get(n)!.premultiply(m);
			stack.push(...(children.get(n) ?? []));
		}
	};
	/** The signed angle from `a` to `b` about `axis` (all unit, a and b normal to it). */
	const angleAbout = (a: THREE.Vector3, b: THREE.Vector3, axis: THREE.Vector3) =>
		Math.atan2(axis.dot(a.clone().cross(b)), a.dot(b));
	const deg = (r: number) => `${Math.round(r / DEG)}°`;
	// Front is where the toes point: +Y in the SC skeletons.
	const front =
		posed.has('lefttoe') && posed.has('leftfoot') ? Math.sign(dir('leftfoot', 'lefttoe').y) || 1 : 1;
	for (const side of ['left', 'right'] as const) {
		const shoulder = `${side}arm`;
		const elbow = `${side}forearm`;
		const wrist = `${side}hand`;
		if (!posed.has(shoulder) || !posed.has(elbow) || !posed.has(wrist)) continue;
		const out = side === 'left' ? -1 : 1;
		const hang = new THREE.Vector3(out * 0.2, front * 0.03, -1).normalize();
		rotateSubtree(shoulder, new THREE.Quaternion().setFromUnitVectors(dir(shoulder, elbow), hang));
		// Roll the upper arm about itself until the elbow hinge lies across
		// the body, so the forearm bends towards the front.
		const upper = dir(shoulder, elbow);
		const hinge = upper.clone().cross(dir(elbow, wrist)).normalize();
		const across = new THREE.Vector3(front, 0, 0).projectOnPlane(upper).normalize();
		const roll = angleAbout(hinge, across, upper);
		rotateSubtree(shoulder, new THREE.Quaternion().setFromAxisAngle(upper, roll));
		// Open (or close) the elbow to a slight bend.
		const bend = upper.angleTo(dir(elbow, wrist));
		const target = 14 * DEG;
		rotateSubtree(elbow, new THREE.Quaternion().setFromAxisAngle(across, target - bend));
		notes.push(`${side} arm: roll ${deg(roll)}, elbow ${deg(bend)} -> ${deg(target)}`);
	}
	return notes;
}

/** Files already read in one assembly, so a model used many times crosses the bridge once. */
type Models = Map<string, Promise<{ info: ModelInfo; buffer: ArrayBuffer }>>;

/**
 * A scene tree drawn unposed, in its root's own frame (a ship and its
 * loadout), with a cell's assembly and materials. An attachment's holder
 * group carries `userData.port`.
 */
export async function buildScene(lib: Library, root: ScenePart, log: string[]): Promise<THREE.Group> {
	const rig = new CharacterRig(lib, root);
	await rig.init(false);
	return buildItem(lib, root, log, 0, rig, new Map(), new Map());
}

/**
 * An item and, recursively, what is attached to it. Each attachment hangs on
 * a bone of the item's skeleton (or one a worn skin adds to it) or, failing
 * that, a node of its geometry (a .cga helper); it is drawn with its own
 * palette, not its parent's.
 */
/** A saved character's face, for the head and what it carries. */
interface Face {
	shapes: MeshShape[];
	field: FaceField;
}

function joined(parts: Uint32Array[]): Uint32Array<ArrayBuffer> {
	const all = new Uint32Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.length;
	}
	return all;
}

/** Metres; hair no larger than this (lashes, brows) casts no shadow. */
const HAIR_SIZE = 0.09;

async function buildItem(
	lib: Library,
	item: ScenePart,
	log: string[],
	depth: number,
	character: CharacterRig,
	looks: Looks,
	models: Models,
	/** The face of the head this hangs on. */
	face?: Face
): Promise<THREE.Group> {
	const pad = '  '.repeat(depth);
	log.push(`${pad}${item.record}`);
	const group = new THREE.Group();
	const palette = item.palette ? { entries: item.palette, decal: item.palette_decal } : undefined;
	const look = looks.get(item.guid);
	for (const piece of item.pieces) {
		const key = piece.geometry.toLowerCase();
		let loading = models.get(key);
		if (!loading) {
			loading = lib.model(piece.geometry);
			models.set(key, loading);
		}
		// One unreadable file (a reference to a missing one) must not blank the
		// whole scene.
		const loaded = await loading.catch((e: unknown) => {
			log.push(`${pad}  ${piece.geometry}: not drawn (${e})`);
			return null;
		});
		if (!loaded) continue;
		const { info, buffer } = loaded;
		const headShape = look?.shapes.find((s) => s.geometry === key && s.offsets.length === info.vertex_count * 3);
		if (look && headShape) {
			const base = new Float32Array(buffer, info.positions_offset, info.vertex_count * 3);
			face = { shapes: look.shapes, field: new FaceField(base, headShape.offsets) };
		}
		const mtlPath = look?.material_file ?? piece.material ?? info.material;
		const mtl = mtlPath ? await lib.material(mtlPath) : null;
		log.push(`${pad}  ${piece.geometry.split('/').pop()}: ${info.vertex_count} vertices, ${info.index_count / 3} triangles`);
		log.push(`${pad}    material ${mtlPath ?? '—'}: ${mtl?.submaterials.length ?? 0} submaterials`);
		// A weighted skin on a posing character binds to the posed skeleton.
		const skin =
			character.posing && info.joints_offset != null && piece.geometry.toLowerCase().endsWith('.skin')
				? { bones: await character.skinBones(piece.geometry), rig: character }
				: undefined;
		group.add(await buildModel(lib, info, buffer, mtl?.submaterials ?? [], depth ? [] : log, palette, look, skin, item.hidden_zones, face && { ...face, geometry: key }));
	}
	if (!item.attachments.length) return group;
	const bones = item.skeleton ? await lib.skeleton(item.skeleton) : [];
	for (const at of item.attachments) {
		const name = at.bone.toLowerCase();
		let bone = name ? bones.find((b) => b.name.toLowerCase() === name) : undefined;
		// Only a part on a character skeleton can use a worn skin's bones.
		if (name && !bone && item.skeleton) bone = await character.find(name);
		let anchor: THREE.Object3D | undefined;
		const posed = name && character.posing && item.skeleton ? await character.posed(name) : null;
		if (!name) {
			// Skinned to this part's skeleton: bind pose, at its origin.
			anchor = group;
		} else if (posed) {
			// On a posing character the bone is where the pose put it.
			anchor = new THREE.Object3D();
			await character.follow(name, anchor.matrix);
			anchor.matrixAutoUpdate = false;
			group.add(anchor);
		} else if (bone) {
			anchor = new THREE.Object3D();
			anchor.position.set(...bone.position);
			anchor.quaternion.set(...bone.rotation);
			group.add(anchor);
		} else {
			group.traverse((o) => {
				if (!anchor && !(o as THREE.Mesh).isMesh && o.name.toLowerCase() === name) anchor = o;
			});
		}
		if (!anchor) {
			log.push(`${pad}  ${at.part.record}: no bone or node ${at.bone}`);
			continue;
		}
		const on = name ? `${at.bone} (${bone || posed ? 'bone' : 'node'})` : 'its skeleton (skinned)';
		log.push(`${pad}  on ${on}${at.item_helper ? ` by its ${at.item_helper}` : ''}:`);
		const child = await buildItem(lib, at.part, log, depth + 1, character, looks, models, face);
		// The port's offset, then the child moved so its own helper (not its
		// origin) sits on the port.
		const holder = new THREE.Group();
		if (at.port) holder.userData.port = at.port;
		holder.position.set(...at.offset_position);
		holder.quaternion.set(...at.offset_rotation);
		if (at.item_helper) {
			const h = await helperMatrix(lib, at.part, child, at.item_helper);
			if (h) {
				child.matrix.copy(h.invert());
				child.matrixAutoUpdate = false;
			} else log.push(`${pad}  ${at.part.record}: no helper ${at.item_helper}`);
		}
		holder.add(child);
		anchor.add(holder);
	}
	return group;
}

/**
 * An item's helper (a bone of its skeleton, else a node of its geometry) in
 * the item's own space.
 */
async function helperMatrix(lib: Library, part: ScenePart, group: THREE.Object3D, name: string): Promise<THREE.Matrix4 | null> {
	const lower = name.toLowerCase();
	if (part.skeleton) {
		const bone = (await lib.skeleton(part.skeleton)).find((b) => b.name.toLowerCase() === lower);
		if (bone)
			return new THREE.Matrix4().compose(
				new THREE.Vector3(...bone.position),
				new THREE.Quaternion(...bone.rotation),
				new THREE.Vector3(1, 1, 1)
			);
	}
	let node: THREE.Object3D | undefined;
	group.traverse((o) => {
		if (!node && !(o as THREE.Mesh).isMesh && o.name.toLowerCase() === lower) node = o;
	});
	if (!node) return null;
	group.updateMatrixWorld(true);
	return new THREE.Matrix4().copy(group.matrixWorld).invert().multiply(node.matrixWorld);
}

/** The box around the vertices `index` uses (positions xyz-packed). */
function indexedBox(positions: Float32Array, index: Uint32Array): THREE.Box3 {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < index.length; i++) {
		const o = index[i] * 3;
		for (let k = 0; k < 3; k++) {
			const v = positions[o + k];
			if (v < min[k]) min[k] = v;
			if (v > max[k]) max[k] = v;
		}
	}
	return index.length
		? new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max))
		: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
}

/**
 * The strips of a hair mesh (triangles that share vertices) from its middle
 * outwards. Strands blend in the order they are drawn, and hair is mostly seen
 * from outside. A strip stays whole: its triangles among another's show as
 * tiles.
 */
function outwards(positions: Float32Array, indices: Uint32Array): Uint32Array<ArrayBuffer> {
	const middle = indexedBox(positions, indices).getCenter(new THREE.Vector3());
	const link = new Map<number, number>();
	const strip = (v: number): number => {
		let at = v;
		for (let up = link.get(at); up !== undefined && up !== at; up = link.get(at)) {
			link.set(at, link.get(up) ?? up);
			at = up;
		}
		return at;
	};
	for (let i = 0; i < indices.length; i += 3) {
		const to = strip(indices[i]);
		link.set(to, to);
		link.set(strip(indices[i + 1]), to);
		link.set(strip(indices[i + 2]), to);
	}
	const strips = new Map<number, { corners: number[]; far: number }>();
	const at = new THREE.Vector3();
	for (let i = 0; i < indices.length; i++) {
		const key = strip(indices[i]);
		let s = strips.get(key);
		if (!s) strips.set(key, (s = { corners: [], far: 0 }));
		s.corners.push(indices[i]);
		s.far += at.fromArray(positions, indices[i] * 3).distanceTo(middle);
	}
	const order = [...strips.values()].sort((a, b) => a.far / a.corners.length - b.far / b.corners.length);
	return Uint32Array.from(order.flatMap((s) => s.corners));
}

/**
 * Which way v of the texture runs at every vertex: along the strands of a hair
 * card. Told from each triangle by itself, a strip shines in tiles.
 */
function strandsAlong(positions: Float32Array, uvs: Float32Array, indices: Uint32Array): Float32Array<ArrayBuffer> {
	const along = new Float32Array(positions.length);
	for (let i = 0; i < indices.length; i += 3) {
		const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
		const [du1, dv1] = [uvs[b * 2] - uvs[a * 2], uvs[b * 2 + 1] - uvs[a * 2 + 1]];
		const [du2, dv2] = [uvs[c * 2] - uvs[a * 2], uvs[c * 2 + 1] - uvs[a * 2 + 1]];
		const way = Math.sign(du1 * dv2 - du2 * dv1);
		for (let axis = 0; axis < 3; axis++) {
			const from = positions[a * 3 + axis];
			const step = way * ((positions[c * 3 + axis] - from) * du1 - (positions[b * 3 + axis] - from) * du2);
			for (const v of [a, b, c]) along[v * 3 + axis] += step;
		}
	}
	for (let v = 0; v < along.length; v += 3) {
		const size = Math.hypot(along[v], along[v + 1], along[v + 2]) || 1;
		for (let axis = 0; axis < 3; axis++) along[v + axis] /= size;
	}
	return along;
}

/** A skin's own bone list and the character rig its bones join (by name). */
interface SkinBinding {
	bones: BoneInfo[];
	rig: CharacterRig;
}

async function buildModel(
	lib: Library,
	info: ModelInfo,
	buf: ArrayBuffer,
	subs: SubMaterialInfo[],
	log: string[],
	palette?: Palette,
	look?: PartLook,
	skin?: SkinBinding,
	/** Zones that something worn covers (`ScenePart.hidden_zones`). */
	hidden: number[] = [],
	face?: Face & { geometry: string }
) {
	const n = info.vertex_count;
	let positions = new Float32Array(buf, info.positions_offset, n * 3);
	let normals = info.normals_offset != null ? new Float32Array(buf, info.normals_offset, n * 3) : null;
	const indices = new Uint32Array(buf, info.indices_offset, info.index_count);
	if (face) {
		const offsets = faceOffsets(face.geometry, positions, face.shapes, face.field);
		({ positions, normals } = moveVertices(positions, normals, indices, offsets));
	}
	const geomAttrs: Record<string, THREE.BufferAttribute> = {
		position: new THREE.BufferAttribute(positions, 3)
	};
	if (normals) geomAttrs.normal = new THREE.BufferAttribute(normals, 3);
	if (info.uvs_offset != null) geomAttrs.uv = new THREE.BufferAttribute(new Float32Array(buf, info.uvs_offset, n * 2), 2);
	// Raw vertex colour under its own name: `color` would make three tint the
	// diffuse with it; LayerBlend decodes decal coordinates from it instead.
	if (info.colors_offset != null)
		geomAttrs.scColor = new THREE.BufferAttribute(new Uint8Array(buf, info.colors_offset, n * 4), 4, true);
	if (geomAttrs.uv && subs.some((s) => s.shader === 'HairPBR'))
		geomAttrs.scAlong = new THREE.BufferAttribute(strandsAlong(positions, geomAttrs.uv.array as Float32Array, indices), 3);
	let skeleton: THREE.Skeleton | null = null;
	if (skin && info.joints_offset != null && info.weights_offset != null) {
		geomAttrs.skinIndex = new THREE.BufferAttribute(new Uint16Array(buf, info.joints_offset, n * 4), 4);
		geomAttrs.skinWeight = new THREE.BufferAttribute(new Uint8Array(buf, info.weights_offset, n * 4), 4, true);
		// The skin's bones, placed where the rig poses them; inverse binds
		// from where the rig rests them. Bones outside the scene graph keep
		// the matrixWorld set here.
		const bones = await Promise.all(
			skin.bones.map(async (b) => {
				const bone = new THREE.Bone();
				bone.name = b.name;
				bone.matrixAutoUpdate = false;
				if (!(await skin.rig.follow(b.name, bone.matrixWorld))) bone.matrixWorld.copy(boneMatrix(b));
				return bone;
			})
		);
		skeleton = new THREE.Skeleton(
			bones,
			await Promise.all(skin.bones.map(async (b) => ((await skin.rig.rest(b.name)) ?? boneMatrix(b)).invert()))
		);
	}

	// Node tree; transforms are parent-relative 3×4 row-major.
	const nodes = info.nodes.map((nd) => {
		const o = new THREE.Object3D();
		o.name = nd.name;
		const t = nd.transform;
		o.matrix.set(t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], 0, 0, 0, 1);
		o.matrixAutoUpdate = false;
		return o;
	});
	const root = new THREE.Group();
	nodes.forEach((o, i) => {
		const p = info.nodes[i].parent;
		(p != null && nodes[p] ? nodes[p] : root).add(o);
	});

	// A file that is one material, not a list (its only entry has no name),
	// covers the whole mesh, whatever its submeshes are numbered.
	const single = subs.length === 1 && !subs[0].name ? subs[0] : null;
	const materialCache = new Map<number, Promise<THREE.Material | null>>();
	let skipped = 0;
	// One mesh for all that share a node and a material: an undersuit comes in
	// some 90 submeshes of eight materials, each drawn once for every lamp.
	const drawn = new Map<string, { sm: (typeof info.submeshes)[number]; parts: Uint32Array[] }>();
	for (const sm of info.submeshes) {
		if (sm.zone != null && hidden.includes(sm.zone)) continue;
		const key = `${sm.node}|${single ? 0 : sm.material}`;
		const part = indices.subarray(sm.first_index, sm.first_index + sm.index_count);
		const same = drawn.get(key);
		if (same) same.parts.push(part);
		else drawn.set(key, { sm, parts: [part] });
	}
	for (const { sm, parts } of drawn.values()) {
		const sub = single ?? subs[sm.material];
		const id = single ? 0 : sm.material;
		if (!materialCache.has(id)) {
			materialCache.set(id, sub ? buildMaterial(lib, sub, palette, look && (single || look.submaterials.includes(id)) ? look : undefined) : Promise.resolve(null));
		}
		const material = await materialCache.get(id)!;
		if (!material) {
			skipped += parts.length;
			continue;
		}
		const g = new THREE.BufferGeometry();
		for (const [k, a] of Object.entries(geomAttrs)) g.setAttribute(k, a);
		let own = parts.length > 1 ? joined(parts) : parts[0];
		if (softEdges.has(material)) own = outwards(geomAttrs.position.array as Float32Array, own);
		g.setIndex(new THREE.BufferAttribute(own, 1));
		// The mesh's own bounds: three would take the whole shared buffer's,
		// which defeats frustum culling and instance culling.
		g.boundingBox = indexedBox(geomAttrs.position.array as Float32Array, own);
		g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
		for (const layer of [material, softEdges.get(material)]) {
			if (!layer) continue;
			let mesh: THREE.Mesh;
			if (skeleton) {
				const skinned = new THREE.SkinnedMesh(g, layer);
				// Model-space bones: no bind transform of the mesh's own.
				skinned.bindMode = THREE.DetachedBindMode;
				skinned.bind(skeleton, new THREE.Matrix4());
				skinned.frustumCulled = false;
				mesh = skinned;
			} else {
				mesh = new THREE.Mesh(g, layer);
			}
			mesh.name = sub?.name ?? `sub${sm.material}`;
			const caster = hairCasters.get(layer);
			if (caster && g.boundingSphere!.radius > HAIR_SIZE) mesh.customDepthMaterial = caster;
			// Brows come with a coat under them; hair hangs over both.
			if (layer !== material) mesh.renderOrder = subs.some((x) => x.features.includes('HAIR_COAT')) ? BLEND_ORDER.brows : BLEND_ORDER.hair;
			else if (layer.userData.onSkin) mesh.renderOrder = BLEND_ORDER.onSkin;
			(sm.node != null && nodes[sm.node] ? nodes[sm.node] : root).add(mesh);
		}
	}
	log.push(`${info.submeshes.length - skipped} submeshes drawn, ${skipped} skipped (proxy / NoDraw)`);
	for (const [i, sub] of subs.entries()) log.push(`  [${i}] ${sub.name} · ${sub.shader} · ${sub.features.join(' ')}`);
	return root;
}
