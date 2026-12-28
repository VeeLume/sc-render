// One inventory cell, set up the way the game's item window is
// (ui/buildingblocks/inventory/components/item/inventory_panel_item_itemwindow):
// a Y-up UI scene, camera fieldOfView 10 looking along +Z with screen-up -Y,
// the item rotated by defaultOrientation (90,0,0) + its category offset and
// fitted to 70% of the cell's width, height and depth, lit by its category's
// light group (rotated (90,180,0), projectors along local +X).
import * as THREE from 'three';
import { type Looks, assemble, visibleBounds } from './assemble';
import { GAME_TONE_MAPPING } from './game-light';
import { Gaze } from './gaze';
import { Library, type MotionChain, type MotionData, type RenderSource } from './library';
import { lightBySurroundings } from './materials/patch';
import { type OpenRenderer, closeRenderer, freeModel, openRenderer } from './renderer';
import { CharacterRig, type PoseEdit, type PosedBone } from './rig';
import { type Stage, type StageCamera, StageRoom } from './stage';
import { type FrameStats, frameStats } from './stats';
import { studioEnvironment } from './studio';
import type { FaceMotion, SceneItem, SceneMotion } from './types';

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

/** The skeleton of the game's women. */
const FEMALE = /\/bhf_[^/]*\.chr$/i;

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

type Point = [number, number, number];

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
	private readonly shaderErrors: OpenRenderer['shaderErrors'];
	private disposed = false;
	private readonly lib: Library;
	/** The shown item's skeleton and what it can play. */
	private rig: CharacterRig | null = null;
	private motions: SceneMotion[] = [];
	/** What `play` asked for: a `SceneMotion.id` or a clip, and one on top; stays over the next `show`. */
	private playing: string | MotionChain | null = null;
	private over: string | null = null;
	private motion: MotionData | null = null;
	/** Whether a character looks at the viewer, or the point it looks at, and how far it has got with that. */
	private watching: boolean | Point = true;
	private gaze = new Gaze();
	/** What `adjust` asked for. */
	private edit: PoseEdit | null = null;
	/** What `playFace` asked for. */
	private face: FaceMotion | null = null;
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
		const { renderer, shaderErrors } = openRenderer(canvas);
		this.renderer = renderer;
		this.shaderErrors = shaderErrors;
		renderer.toneMapping = THREE.LinearToneMapping;
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFShadowMap;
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
		if (width < 1 || height < 1 || this.disposed) return;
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

		for (const n of fx.notes) log.push(`note: ${n}`);
		const rig = new CharacterRig(this.lib, fx.root);
		const character = !!fx.root.skeleton?.toLowerCase().endsWith('.chr') && fx.root.pieces.length === 0;
		await rig.init(pose ?? character, fx.clip);
		for (const n of rig.notes) log.push(`pose: ${n}`);
		if (fx.look) await rig.look(fx.look).catch((e: unknown) => log.push(`look ${fx.look}: ${e}`));
		const model = await assemble(this.lib, fx.root, log, rig, looks);
		const [wanted, wantedOver] = [this.playing, this.over];
		const motion = await this.motionFor(rig, fx.motions).catch((e: unknown) => {
			log.push(`motion ${typeof this.playing === 'string' ? this.playing : 'chain'}: ${e}`);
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
		let s = FIT * Math.min(fx.aspect / size.x, 1 / size.y, 1 / size.z);
		let fit = this.frame;
		if (keepView && this.frame) {
			s = this.frame.scale;
			centre.copy(this.frame.centre);
		} else {
			fit = { scale: s, centre: centre.clone() };
		}
		log.push(`extents ${size.toArray().map((v) => v.toFixed(3)).join(' ')} | scale ${s.toFixed(4)}`);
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
			freeModel(this.renderer, this.item);
			this.item.traverse((o) => (o as THREE.SkinnedMesh).skeleton?.dispose());
		}
		this.aspect = fx.aspect;
		this.frame = fit;
		// Measured standing still; from here on it may move.
		this.rig = rig;
		rig.edit = this.edit;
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
		if (wanted !== this.playing || wantedOver !== this.over) await this.start(this.playing, this.over);
		log.push(...this.shaderErrors());
		return log;
	}

	/**
	 * Play one of the shown item's motions (`SceneItem.motions`, by id, or any
	 * `.caf` for its skeleton, by path) over and over, or `null` to stand
	 * still again. `over` is a `.caf` laid on top for the upper body, in
	 * place of the motion's own. The next `show` goes on with it. Frames are
	 * drawn only while the canvas is on screen and its window shows
	 * (`RenderSource.shown`). Rejects if it cannot be read.
	 */
	play(id: string | null, over: string | null = null): Promise<void> {
		return this.start(id, over);
	}

	/**
	 * Play animations one after the other, each fading into the next, over and
	 * over. A step's clip may be the id of a motion, as in `play`. A changed
	 * chain goes on from the moment the last one was at.
	 */
	playChain(chain: MotionChain): Promise<void> {
		return this.start(chain, null);
	}

	/**
	 * Play a face animation of the game's on the figure's head, along with its
	 * motion, or `null` for the face at rest. Both start together: a shorter
	 * face stays as it ends until the motion starts over, during a longer one
	 * the motion repeats. A figure without the head it is for is left as it is.
	 * Stays over the next `show`; `capture` takes the face at rest.
	 */
	playFace(face: FaceMotion | null) {
		this.face = face;
		this.follow();
	}

	/** Seconds until what plays starts over; 0 for a held pose. */
	get duration(): number {
		const [body, face] = [this.motion, this.face].map((m) => (m ? (m.frames - 1) / m.fps : 0));
		// A little longer than the motion is no reason for another round.
		return body ? body * Math.max(1, Math.ceil(face / body - 0.05)) : face;
	}

	/** The moment of the motion shown now, in seconds. */
	get time(): number {
		return this.duration ? this.seconds() % this.duration : 0;
	}

	/** Seconds one of the shown item's motions, or any `.caf`, lasts; 0 for a held pose. */
	async durationOf(id: string, over: string | null = null): Promise<number> {
		const motion = this.rig && (await this.motionOf(this.rig, this.motions, id, over));
		return motion ? (motion.frames - 1) / motion.fps : 0;
	}

	private async start(id: string | MotionChain | null, over: string | null): Promise<void> {
		const goesOn = typeof id === 'object' && typeof this.playing === 'object' && id && this.playing;
		if (!goesOn && (id !== this.playing || over !== this.over)) this.started = performance.now();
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
	 * turned, until that is over its shoulder. On from the start. A point in
	 * the figure's space is looked at from every side the same.
	 */
	lookAtViewer(on: boolean | Point) {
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

	/**
	 * Change every pose the figure takes, still or in a motion, before its head
	 * turns to the viewer; `null` for none. Stays over the next `show`.
	 */
	adjust(edit: PoseEdit | null) {
		this.edit = edit;
		if (this.rig) this.rig.edit = edit;
		this.follow();
	}

	/** The figure as it is now, its head `step` seconds further towards the viewer. */
	private pose(step: number) {
		const { rig, model, gaze } = this;
		if (!rig || !model) return;
		if (this.held !== null) step = Infinity;
		model.updateWorldMatrix(true, false);
		const viewer = Array.isArray(this.watching) ? new THREE.Vector3(...this.watching) : this.watching ? this.viewerFrom(model) : null;
		const face = this.face && { motion: this.face, seconds: this.time };
		this.turning = !rig.move(this.motion, this.seconds(), { gaze, viewer, step }, face);
	}

	private viewerFrom(model: THREE.Object3D): THREE.Vector3 {
		return model.worldToLocal((this.outer ?? this.camera).position.clone());
	}

	/** Where the viewer is in the figure's space (metres, +Z up, it faces +Y), as `lookAtViewer` takes it. */
	get viewer(): Point | null {
		this.model?.updateWorldMatrix(true, false);
		return this.model && this.viewerFrom(this.model).toArray();
	}

	/** The shown item or figure in its own space, to measure on; not to be changed. */
	get figure(): THREE.Object3D | null {
		return this.model;
	}

	/** Where a posed figure's bones are now, by lower-case name; empty for anything else. */
	bones(): Map<string, PosedBone> {
		return this.rig?.bones() ?? new Map();
	}

	/** The viewer or the figure has turned: let the head follow. */
	private follow() {
		this.pose(0);
		this.render();
		this.run();
	}

	private async motionFor(rig: CharacterRig, motions: SceneMotion[]): Promise<MotionData | null> {
		const id = this.playing;
		if (id === null) return null;
		if (typeof id === 'string') return this.motionOf(rig, motions, id, this.over);
		const steps = id.steps.map((s) => {
			const known = motions.find((m) => m.id === s.clip);
			return known ? { ...s, clip: known.clip, over: s.over ?? known.over } : s;
		});
		return steps.length ? rig.chain({ ...id, steps }) : null;
	}

	private async motionOf(rig: CharacterRig, motions: SceneMotion[], id: string, over: string | null): Promise<MotionData | null> {
		const known = motions.find((m) => m.id === id);
		const clip = known?.clip ?? (id.endsWith('.caf') ? id : undefined);
		return clip ? rig.motion(clip, over ?? known?.over ?? null) : null;
	}

	private seconds(): number {
		return this.held ?? (performance.now() - this.started) / 1000;
	}

	/** Draw frame after frame for as long as something moves in view. */
	private run() {
		// A held pose has one frame, and that is drawn already.
		const moves = !this.disposed && this.held === null && (this.turning || this.duration > 0);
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
		let due = 0;
		const step = (now: number) => {
			this.tick = requestAnimationFrame(step);
			// 60 a second on any screen: a faster one leaves some out.
			if (now < due - 1) return;
			due = Math.max(due + 1000 / 60, now);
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
		this.renderer.shadowMap.type = room ? THREE.BasicShadowMap : THREE.PCFShadowMap;
		this.scene.background = room ? new THREE.Color(0) : null;
		this.camera.fov = stage?.fov ?? FOV;
		this.turn?.quaternion.identity();
		if (this.shown) this.setLights(this.shown.fx, this.shown.opts);
		this.applyView();
		log.push(...this.shaderErrors());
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
			this.stage.place(frame, scale, FEMALE.test(fx.root.skeleton ?? ''));
			this.lightAround(0, 1, 'game');
			this.scene.environmentRotation.set(0, 0, 0);
			lightBySurroundings(true);
			this.scene.environment = null;
			if (bounce) {
				if (this.item) this.scene.remove(this.item);
				this.scene.environment = this.stage.capture(this.renderer, this.scene, frame, scale);
				if (this.item) this.scene.add(this.item);
			}
			this.scene.environmentIntensity = bounce;
			// Measured once per show: a turn or a step must not make it flicker.
			this.placeCamera();
			this.pose(0);
			this.stage.compile(this.renderer, this.scene, this.camera);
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
		// All side by side: drawing would wait for one program after the other.
		this.renderer.compile(this.scene, this.camera);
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

	/** Zoom and pan so that a point in the figure's space is in the middle, with `height` metres from top to bottom. */
	closeUp(at: Point, height: number) {
		if (!this.model) return;
		this.model.updateWorldMatrix(true, false);
		this.camera.updateMatrixWorld();
		const p = this.model.localToWorld(new THREE.Vector3(...at));
		const axis = (i: number) => new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, i);
		const away = this.distance - p.dot(axis(2));
		this.pan.set(p.dot(axis(0)), p.dot(axis(1)));
		this.zoom = away / (this.distance * height * this.model.matrixWorld.getMaxScaleOnAxis() * this.fit);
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
		if (this.disposed) return;
		this.disposed = true;
		this.watch.disconnect();
		// What is still loading finds nothing to go on with.
		this.rig = null;
		this.motion = null;
		this.run();
		this.generation++;
		this.stageAsked++;
		this.dropStage();
		closeRenderer(this.renderer);
	}

	/** Draw a frame and count what it costs. */
	stats(): FrameStats {
		return frameStats(this.renderer, () => this.render());
	}

	render() {
		if (this.disposed) return;
		lightBySurroundings(!!this.stage);
		if (this.stage) this.stage.draw(this.renderer, this.scene, this.outer ?? this.camera);
		else this.renderer.render(this.scene, this.camera);
	}
}
