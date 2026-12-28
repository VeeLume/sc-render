// Draws a case of `render/cases` and holds it still: for the lab's Checks page
// and for `render/render.mjs`, which has no window.
import * as THREE from 'three';
import * as sc from '@veelume/sc-render';
import type { ChildSpec, HangarShip, InventoryNode, ItemSummary, ShipSummary, TryOn } from '../bindings';
import { faceClipOf, headOf } from '../face';
import { attached, everything } from '../inventory';
import { INVENTORY_LIGHT } from '../light';
import { makeClip, toBase64, type ClipEncoder } from '../clips/make';
import { FORMATS, TARGETS, type ClipFormat } from '../clips/targets';
import { clipName, find, fits, movesBody } from './find';
import { base64, sheet, stack } from './pictures';
import { overbent } from './joints';
import { poseEdit, type Pose, type Rest } from './pose';
import { placesOf, readIndex, search, type Moment, type PoseIndex, type Search } from './poses';
import { sphere } from './spheres';
import { boneOf, boundsOf, middleOf, touches } from './touch';
import { garments, slotOf } from './wardrobe';

/** What to draw: an item, a figure or a ship, and how. */
export interface Case {
	/** The picture's name; by default after what is drawn. */
	name?: string;

	/** An item by record name, GUID or label. */
	item?: string;
	/** An item of the player's inventory dump with what is attached to it, by record name or label. */
	inventory?: string;
	/** A shop mannequin or the player's character. */
	figure?: 'mannequin' | 'character';
	/** What it puts on, as `item`. */
	worn?: string[];
	/** A ship by record name or label. */
	ship?: string;
	/** One of the made-up spheres. */
	sphere?: string;

	/** Of the canvas: 800 x 800, a ship 1280 x 720. */
	size?: [number, number];

	// Items and figures.
	body?: 'Female' | 'Male';
	/** The picture as in an inventory slot (`Cell.capture`), this many pixels high. */
	capture?: number;
	/** The name of one of `STAGES`, or part of it. */
	stage?: string;
	/** A motion's id or a clip, one on top for the upper body, and the moment in seconds. */
	motion?: string;
	over?: string;
	time?: number;
	/** The game's face animation for a character: a `_face.caf`, or `true` for the one that goes with `motion`. */
	face?: string | true;
	/** `false`: a character looks ahead, not at the viewer; or at a point in its own space. */
	look?: boolean | [number, number, number];
	/** The figure's motion or stand, changed: arms, fingers, face, any bone. */
	pose?: Pose;
	/** Items on the figure's bones, in its hands above all. */
	hold?: Held[];
	/** Say how far these are apart: parts of the figure ("right hand", "left index", "head" ..., or a bone), items of `hold`, "floor". */
	touch?: [string, string][];
	/** Text over the picture, as on a meme; a line break where it has one. */
	caption?: { top?: string; bottom?: string };
	/** `Cell.setView`. */
	turn?: number;
	zoom?: number;
	pan?: [number, number];
	/** Instead of `zoom` and `pan`: a part as in `touch` in the middle, and the metres from top to bottom (0.4). */
	close?: { on: string; height?: number };
	/** Through a camera of the stage's own (`Cell.through`). */
	camera?: sc.StageCamera;

	// Ships.
	mode?: sc.ShipMode;
	location?: string;
	detail?: sc.HoloDetail;
	/** Where the camera stands from the ship's centre, in its radii. */
	from?: [number, number, number];

	/** Draw this many frames more and time them. */
	frames?: number;

	/** For `clip`: a figure's animations one after the other, as a file. */
	clip?: {
		/** Paths of `.caf`s or a motion's id; what is left out of a step: all of it, from its start, blended for 0.3 s. */
		steps: (Partial<sc.MotionStep> & { clip: string })[];
		/** The last goes over into the first (true). */
		looped?: boolean;
		/** One of `TARGETS` by its id ("any"), and what to choose from it; `pixels` is the width and height. */
		target?: string;
		format?: ClipFormat;
		pixels?: number;
		/** A colour behind the figure. */
		background?: string;
		outline?: boolean;
	};
}

/** An item on a bone. */
export interface Held {
	/** As `Case.item`. */
	item: string;
	/** By default the bone of the right hand that carries items. */
	bone?: string;
	/** Metres and degrees (X, then Y, then Z) in the bone's frame. */
	at?: [number, number, number];
	turn?: [number, number, number];
	/** The item's own bone or node that meets the bone, instead of its origin. */
	helper?: string;
}

/** Where the pictures are drawn: the lab, or a page of `lab-serve`. */
export interface Host {
	/** One of the lab's commands, by its name there. */
	command<T>(name: string, args?: Record<string, unknown>): Promise<T>;
	source: sc.RenderSource;
	/** Where the body is in all its animations; only `lab-serve` has it. */
	poses?(body: 'Female' | 'Male'): Promise<{ info: Parameters<typeof readIndex>[0]; buffer: ArrayBuffer }>;
	/** Puts a new canvas on the page: a disposed view's has lost its context. */
	canvas(): HTMLCanvasElement;
}

/** A sheet to choose from: `lines` say by its numbers what a case takes. */
export interface Choice {
	heading: string;
	png: string;
	lines: string[];
}

/** What a case needs and this machine does not have. */
class Missing extends Error {}

/** The picture's file name, without its extension: two digits first, so a folder sorts as its case file does. */
export function nameOf(k: Case, i: number): string {
	const what = k.name ?? k.item ?? k.inventory ?? k.sphere ?? (k.ship ? `${k.ship}-${k.mode ?? 'holo'}` : `${k.figure}-${k.stage ?? 'cell'}`);
	return `${String(i + 1).padStart(2, '0')}-${what.replace(/[^A-Za-z0-9_-]+/g, '_')}`;
}

/** The one that is called exactly so, else the first whose label has the words. */
function named<T extends { label: string; record: string | null }>(all: T[], name: string): T | undefined {
	const wanted = name.toLowerCase();
	return (
		all.find((x) => x.record?.toLowerCase() === wanted) ??
		all.find((x) => x.label.toLowerCase() === wanted) ??
		all.find((x) => x.label.toLowerCase().includes(wanted) || x.record?.toLowerCase().includes(wanted))
	);
}

/** The bone the game hangs a held item on. */
const HAND = 'rightweaponbone';

/** Degrees about X, then Y, then Z as a quaternion. */
function turned(by: [number, number, number]): [number, number, number, number] {
	const [x, y, z] = by.map((d) => (d * Math.PI) / 180);
	return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'ZYX')).toArray();
}

/** `picture` with white, black-edged text at its top and bottom, as large as fits. */
function captioned(picture: HTMLCanvasElement, caption: Case['caption']): HTMLCanvasElement {
	if (!caption) return picture;
	const out = document.createElement('canvas');
	const { width, height } = Object.assign(out, { width: picture.width, height: picture.height });
	const g = out.getContext('2d')!;
	g.drawImage(picture, 0, 0);
	Object.assign(g, { textAlign: 'center', textBaseline: 'middle', fillStyle: '#fff', strokeStyle: '#000', lineJoin: 'round' });
	const write = (text: string, bottom: boolean) => {
		const lines = text.toUpperCase().split('\n');
		let size = height / 8;
		const font = () => (g.font = `900 ${size}px Impact, "Arial Black", sans-serif`);
		for (font(); size > 8 && lines.some((l) => g.measureText(l).width > width * 0.92); font()) size *= 0.95;
		g.lineWidth = size / 6;
		lines.forEach((line, i) => {
			const y = bottom ? height - (lines.length - i - 0.35) * size * 1.08 : (i + 0.65) * size * 1.08;
			g.strokeText(line, width / 2, y);
			g.fillText(line, width / 2, y);
		});
	};
	if (caption.top) write(caption.top, false);
	if (caption.bottom) write(caption.bottom, true);
	return out;
}

/** Milliseconds a frame takes until its pixels can be read. */
function time(view: sc.Cell | sc.ShipView, frames: number) {
	const gl = view.renderer.getContext();
	const pixel = new Uint8Array(4);
	const each = Array.from({ length: frames }, () => {
		const start = performance.now();
		view.render();
		gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
		return performance.now() - start;
	}).sort((a, b) => a - b);
	return { median: +each[frames >> 1].toFixed(2), worst: +each[frames - 1].toFixed(2) };
}

/** Draws case after case, items and figures all in one cell. */
export class Artist {
	cell: sc.Cell | null = null;
	ship: sc.ShipView | null = null;
	private readonly inventory: () => Promise<InventoryNode[]>;
	private readonly player: () => Promise<InventoryNode>;

	constructor(private readonly host: Host) {
		this.inventory = this.once('load_inventory');
		this.player = this.once('load_character');
	}

	/** Ask a file of the player's only once, and say so when there is none. */
	private once<T>(name: string): () => Promise<T> {
		let answer: Promise<T> | undefined;
		const ask = async () => {
			// As an error from `lab-serve`, as its text from the app.
			const v = await this.host.command<T | null>(name).catch((e: unknown) => {
				throw /no inventory dump|inventory\.json/.test(String(e)) ? new Missing('no inventory dump') : e;
			});
			if (!v) throw new Missing(`nothing from ${name}`);
			return v;
		};
		return () => (answer ??= ask());
	}

	dispose() {
		this.cell?.dispose();
		this.ship?.dispose();
		this.cell = this.ship = null;
	}

	private async guidOf(item: string): Promise<string> {
		if (/^[0-9a-f-]{36}$/i.test(item)) return item;
		const hit = named(await this.host.command<ItemSummary[]>('search_items', { query: item }), item);
		if (!hit) throw new Error(`no item: ${item}`);
		return hit.guid;
	}

	private async sceneOf(k: Case, shape: number, log: string[], notes: string[]): Promise<{ scene: sc.SceneItem; looks?: sc.Looks; file?: string; left_out?: string[] }> {
		const body = k.body ?? 'Female';
		if (k.sphere) return { scene: sphere(k.sphere) };
		if (k.item) return { scene: await this.host.command('item_scene', { guid: await this.guidOf(k.item), body }) };
		if (k.inventory) {
			const node = named(everything(await this.inventory()).filter((n) => n.guid), k.inventory);
			if (!node) throw new Missing(`not in the inventory: ${k.inventory}`);
			return { scene: await this.host.command('item_scene', { guid: node.guid, children: attached(node), body }) };
		}
		if (!k.figure) throw new Error('a case names an item, inventory, figure, ship or sphere');
		let character: ChildSpec | null = null;
		let looks: sc.Looks | undefined;
		let saved: string | undefined;
		if (k.figure === 'character') {
			const node = await this.player();
			character = { port: '', guid: node.guid!, children: attached(node) };
			const [file] = await this.host.command<{ path: string }[]>('list_character_files');
			if (file) {
				const { parts, notes } = await this.host.command<{ parts: sc.PartLook[]; notes: string[] }>('character_look', { path: file.path });
				log.push(...notes);
				looks = new Map(parts.map((p) => [p.item, p]));
				saved = file.path;
			}
		}
		const worn = await Promise.all((k.worn ?? []).map((w) => this.guidOf(w)));
		const { scene, left_out } = await this.host.command<TryOn>('try_on', { body, character, worn });
		notes.push(...left_out.map((l) => `not worn: ${l}`));
		await Promise.all((k.hold ?? []).map(async (h, i) => {
			const held = await this.host.command<sc.SceneItem>('item_scene', { guid: await this.guidOf(h.item), body });
			scene.root.attachments.push({
				bone: h.bone ?? HAND,
				offset_position: h.at ?? [0, 0, 0],
				offset_rotation: turned(h.turn ?? [0, 0, 0]),
				item_helper: h.helper ?? null,
				port: `held ${i}`,
				part: held.root
			});
		}));
		// As wide as the canvas allows, within what suits a figure.
		return { scene: { ...scene, aspect: Math.min(3 / 4, Math.max(0.35, shape)) }, looks, file: saved, left_out };
	}

	/** Where the bones of a figure's head are at rest. */
	private async faceOf(part: sc.ScenePart): Promise<Rest> {
		const head = headOf(part);
		const bones = head ? await this.host.source.skeleton(head) : [];
		return new Map(bones.map((b) => [b.name.toLowerCase(), new THREE.Vector3(...b.position)]));
	}

	/** The case's face animation on the figure's head. */
	private async faceMotion(k: Case, scene: sc.SceneItem, file: string | undefined): Promise<sc.FaceMotion | null> {
		if (!k.face) return null;
		const geometry = headOf(scene.root);
		if (!geometry) throw new Error('the figure has no head for a face animation');
		const body = scene.motions.find((m) => m.id === k.motion)?.clip ?? k.motion;
		if (k.face === true && !body) throw new Error('"face": true goes with a "motion"');
		const clip = k.face === true ? faceClipOf(body!) : k.face;
		return this.host.command('face_motion', { geometry, clip, file: file ?? null });
	}

	private async showCell(k: Case, log: string[], notes: string[] = []) {
		this.ship?.dispose();
		this.ship = null;
		const [width, height] = k.size ?? [800, 800];
		const stage = k.stage ? sc.STAGES.find((s) => s.name.toLowerCase().includes(k.stage!.toLowerCase())) : null;
		if (stage === undefined) throw new Error(`no stage: ${k.stage}`);
		const { scene, looks, file, left_out = [] } = await this.sceneOf(k, width / height, log, notes);
		const face = await this.faceMotion(k, scene, file);
		const view = (this.cell ??= new sc.Cell(this.host.canvas(), this.host.source));
		view.lookAtViewer(k.look ?? true);
		view.hold(k.time ?? 0);
		// Before `show`: a stage's exposure is measured there, once.
		view.resize(width, height, 1);
		view.through(k.camera ?? null);
		log.push(...(await view.setStage(stage)));
		const short = new Set<string>();
		// Measuring takes every bone, which only a pose moves.
		const pose = k.pose ?? (k.touch && {});
		const edit = pose ? poseEdit(pose, pose.face && (await this.faceOf(scene.root)), short) : null;
		// A commit's renderer from before it could (`--against`) does without.
		if (edit || view.adjust) view.adjust(edit);
		if (face || view.playFace) view.playFace(face);
		await view.play(k.motion ?? null, k.over ?? null);
		log.push(...(await view.show(scene, INVENTORY_LIGHT, false, looks)));
		view.setView({ turn: k.turn, zoom: k.zoom, pan: k.pan });
		if (k.close) {
			const bone = boneOf(k.close.on, view.bones());
			if (!bone) throw new Error(`close: no part ${k.close.on}`);
			view.closeUp(middleOf(bone, view.bones()).toArray(), k.close.height ?? 0.4);
		}
		notes.push(...short);
		if (k.pose && view.bones) notes.push(...overbent(view.bones(), scene.root.skeleton ?? ''));
		if (k.touch) notes.push(...touches(view.figure!, view.bones(), (k.hold ?? []).map((h) => h.item), k.touch));
		return { view, left_out, picture: captioned(k.capture ? view.capture(k.capture) : view.canvas, k.caption) };
	}

	private async showShip(k: Case, log: string[]) {
		this.dispose();
		const [width, height] = k.size ?? [1280, 720];
		const hit = named(await this.host.command<ShipSummary[]>('list_ships'), k.ship!);
		if (!hit) throw new Error(`no ship: ${k.ship}`);
		const { scene } = await this.host.command<HangarShip>('ship_view', { guid: hit.guid });
		const c = this.host.canvas();
		// The holo picks its detail by the size it is seen at.
		Object.assign(c.style, { width: `${width}px`, height: `${height}px` });
		const view = (this.ship = new sc.ShipView(c, this.host.source, { mode: k.mode ?? 'holo', detail: k.detail ?? 'auto' }));
		view.resize(width, height, 1);
		if (k.location) await view.setLocation(await this.host.command<sc.Location>('location', { id: k.location }));
		log.push(...(await view.show(scene)));
		if (k.from) view.lookFrom(k.from);
		await view.settled();
		view.render();
		return { view, picture: c };
	}

	/** The case's picture; `skipped` says what the machine lacks for it. */
	async shot(k: Case) {
		const start = performance.now();
		const [log, notes]: string[][] = [[], []];
		try {
			const { view, picture } = await (k.ship ? this.showShip(k, log) : this.showCell(k, log, notes));
			const png = base64(picture);
			return {
				png,
				size: [picture.width, picture.height],
				ms: Math.round(performance.now() - start),
				stats: view.stats(),
				frame: k.frames ? time(view, k.frames) : undefined,
				errors: log.filter((l) => /shader error|not drawn|^face:/.test(l)),
				/** What to know of the pose: what it does not reach, bends too far or touches. */
				notes,
				log
			};
		} catch (e) {
			if (e instanceof Missing) return { skipped: e.message, errors: [] };
			throw e;
		}
	}

	/**
	 * A figure's case, and the same pose from all sides and close up in the
	 * inventory's light. It looks everywhere at where the case's viewer is.
	 */
	async views(k: Case) {
		if (!k.figure) throw new Error('only a figure has views');
		const own = await this.shot(k);
		if (!own.png) return { ...own, png: undefined };
		const look = k.look === undefined || k.look === true ? (this.cell!.viewer ?? true) : k.look;
		const [column, tall] = [320, 500];
		const plain: Case = { figure: k.figure, body: k.body, worn: k.worn, hold: k.hold, motion: k.motion, over: k.over, time: k.time, face: k.face, pose: k.pose ?? {}, look };
		const { view } = await this.showCell({ ...plain, size: [column, tall] }, []);
		const bones = view.bones();
		const cells: { label: string; png: string }[] = [];
		/** `from`: where the viewer stands, degrees to the figure's left of its front. */
		const add = (label: string, from: number, at: THREE.Vector3, height: number) => {
			view.setView({ turn: -from });
			view.closeUp(at.toArray(), height);
			cells.push({ label, png: base64(view.canvas) });
		};
		const box = boundsOf(view.figure!);
		const size = box.getSize(new THREE.Vector3());
		const whole = 1.1 * Math.max(size.z, (Math.hypot(size.x, size.y) * tall) / column);
		for (const [label, from] of [['front', 0], ['its left', 90], ['back', 180], ['its right', -90]] as const) add(label, from, box.getCenter(new THREE.Vector3()), whole);
		view.resize(column, column, 1);
		const middle = (part: string) => middleOf(boneOf(part, bones)!, bones);
		const head = bones.get('head')!;
		const ahead = new THREE.Vector3(0, 1, 0).transformDirection(head.at.clone().multiply(head.bind!.clone().invert()));
		const facing = THREE.MathUtils.radToDeg(Math.atan2(-ahead.x, ahead.y));
		add('face', facing, middle('head'), 0.36);
		add('face, from its left', facing + 60, middle('head'), 0.36);
		const [left, right] = [middle('left foot'), middle('right foot')];
		const feet = left.clone().lerp(right, 0.5);
		const wide = 0.35 + left.distanceTo(right);
		add('feet', 0, feet, wide);
		add('feet, from its left', 90, feet, wide);
		for (const [side, out] of [['left', 90], ['right', -90]] as const) {
			const hand = middle(`${side} hand`);
			const front = hand.y > middle('hips').y - 0.05;
			add(`${side} hand${front ? '' : ', from behind'}`, front ? 0 : 180, hand, 0.32);
			add(`${side} hand, from its ${side}`, out, hand, 0.32);
		}
		return { ...own, png: await stack([
			{ heading: 'as asked', png: own.png },
			{ heading: 'all round', png: await sheet(cells, 4, column) }
		]) };
	}

	/**
	 * Pictures of the animations and items that have the words, to choose from:
	 * three moments of each clip, played by the figure of `k`. `paths` are what a
	 * case takes as `motion`, `items` as `hold` or `worn`.
	 */
	async find(query: string, k: Case = {}, { limit = 12, each = false, only }: { limit?: number; each?: boolean; only?: 'motions' | 'items' } = {}) {
		const body = k.body ?? 'Female';
		const sections: { heading: string; png: string; lines: string[] }[] = [];
		const more = (found: number, shown: number) => (found > shown ? `, ${shown} of ${found}` : '');
		if (only !== 'items') {
			const all = (await this.host.command<string[]>('list_motions', { body })).filter(movesBody);
			const found = find(all, query, clipName, (p) => p.slice(p.indexOf('#') + 1), each);
			const shown = found.slice(0, limit);
			if (shown.length) sections.push({ heading: `${query}: animations${more(found.length, shown.length)}`, ...(await this.moments(shown, k)) });
		}
		if (only !== 'motions') {
			const all = await this.host.command<ItemSummary[]>('search_items', { query, limit: 5000 });
			const found = find(all, query, (i) => i.record, (i) => i.label, each);
			const cells: { label: string; png?: string }[] = [];
			const lines: string[] = [];
			for (const { what, alike } of found) {
				if (cells.length === limit) break;
				// Some have no model, or an empty one.
				const png = await this.shot({ item: what.guid, body, size: [240, 240] }).then((s) => (s.stats?.triangles ? s.png : null), () => null);
				if (!png) continue;
				cells.push({ label: `${cells.length + 1}  ${/^<=/.test(what.label) ? what.record : what.label}`, png });
				lines.push(`${String(cells.length).padStart(3)}  ${what.record}  "${what.label}", ${what.kind}${alike ? `, ${alike} more like it` : ''}`);
			}
			if (cells.length) sections.push({ heading: `${query}: items${more(found.length, cells.length)}`, png: await sheet(cells, 8, 240), lines });
		}
		return sections;
	}

	/**
	 * What there is to wear for a part of the body, on the figure of `k` over
	 * what that wears. The lines have what a case takes as `worn`.
	 */
	async clothes(slot: string, words: string, k: Case = {}, { limit = 48, page = 1, each = false } = {}): Promise<Choice | null> {
		const { kind: _, ...look } = slotOf(slot);
		const all = garments(await this.host.command<ItemSummary[]>('search_items', { query: '_', limit: 1e6 }), slotOf(slot), words, each);
		const cells: { label: string; png: string }[] = [];
		const lines: string[] = [];
		let without = 0;
		for (const { what, alike } of all.slice((page - 1) * limit, page * limit)) {
			const worn = [...(look.with ?? []), ...(k.worn ?? []), what.guid];
			const { view, left } = await this.showCell({ figure: 'mannequin', ...k, size: [200, 240], worn, pose: {} }, []).then(
				({ view, left_out }) => ({ view, left: left_out.includes(what.guid) }),
				(e) => {
					if (e instanceof Missing) throw e;
					return { view: null, left: true };
				}
			);
			if (!view || left) {
				without++;
				continue;
			}
			view.setView({ turn: look.turn });
			const at = look.part ? middleOf(boneOf(look.part, view.bones())!, view.bones()).add(new THREE.Vector3(0, 0, look.at)) : new THREE.Vector3(0, -(look.behind ?? 0), look.at);
			view.closeUp(at.toArray(), look.height);
			const label = /^<=/.test(what.label) ? what.record : what.label;
			cells.push({ label: `${cells.length + 1}  ${label}`, png: base64(view.canvas) });
			lines.push(`${String(cells.length).padStart(3)}  ${what.record}  "${what.label}"${alike ? `, ${alike} more cuts and colours` : ''}`);
		}
		if (!cells.length) return null;
		if (without) lines.push(`     ${without} more have no model for this body or no place on it`);
		const pages = Math.ceil(all.length / limit);
		return { heading: `${slot}${words && `: ${words}`}, ${all.length}${pages > 1 ? `, page ${page} of ${pages}` : ''}`, png: await sheet(cells, 8, 200), lines };
	}

	private readonly indexes = new Map<string, Promise<PoseIndex>>();

	private indexFor(body: 'Female' | 'Male'): Promise<PoseIndex> {
		if (!this.host.poses) throw new Error('the pose index is only there without a window (just render poses)');
		let index = this.indexes.get(body);
		if (!index) this.indexes.set(body, (index = this.host.poses(body).then(({ info, buffer }) => readIndex(info, buffer))));
		return index;
	}

	/**
	 * Moments of the game's animations by how the body is in them: the kinds
	 * there are, or with `like` those nearest to that case's pose. Each on the
	 * figure of `k`, turned to face the viewer. The lines have what a case takes
	 * as `motion` and `time`.
	 */
	async poses(words: string, k: Case = {}, { like, near, by, limit = 32, page = 1 }: { like?: Case; near?: string; by?: string; limit?: number; page?: number } = {}): Promise<Choice | null> {
		const body = k.body ?? like?.body ?? 'Female';
		const index = await this.indexFor(body);
		const wanted: Search = { near, by, limit, from: (page - 1) * limit };
		const asked = words.toLowerCase().split(/\s+/).filter(Boolean);
		if (asked.length) wanted.named = (clip) => fits(asked, clip.slice(clip.indexOf('#') + 1));
		if (like) {
			const { view } = await this.showCell({ figure: 'mannequin', ...like, body, look: false, pose: like.pose ?? {}, size: [64, 64] }, []);
			wanted.like = placesOf(view.bones(), index.points);
		}
		const { found, moments } = search(index, wanted);
		if (!moments.length) return null;
		const { view } = await this.showCell({ figure: 'mannequin', ...k, body, look: false, pose: {}, motion: undefined, size: [200, 260] }, []);
		// All at once: reading them is most of the wait.
		await Promise.all(moments.map(({ clip }) => view.durationOf(clip).catch(() => 0)));
		const cells: { label: string; png?: string }[] = [];
		const lines: string[] = [];
		const add = async (m: Moment, n: number) => {
			await view.play(m.clip);
			view.hold(m.seconds);
			const box = new THREE.Box3();
			const bones = view.bones();
			for (const p of index.points) if (bones.has(p)) box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(bones.get(p)!.at));
			const size = box.getSize(new THREE.Vector3());
			view.setView({ turn: 20 - m.turned });
			// The bones end before the body does.
			view.closeUp(box.getCenter(new THREE.Vector3()).toArray(), Math.max(1.3, size.z + 0.5, Math.hypot(size.x, size.y) * 1.2 + 0.3));
			const off = m.off === undefined ? '' : `, ${m.off.toFixed(0)} cm off`;
			cells.push({ label: `${n}  ${clipName(m.clip)}${off}`, png: base64(view.canvas) });
			lines.push(`${String(n).padStart(3)}  ${m.clip}  time ${m.seconds.toFixed(2)}${off}${m.alike ? `, ${m.alike} more ${like ? 'like it' : 'moments like it'}` : ''}`);
		};
		for (const [i, m] of moments.entries()) await add(m, i + 1);
		await view.play(null);
		const what = [words, near && `near ${near}`, like && `like ${like.name ?? 'the case'}`].filter(Boolean).join(', ') || 'all kinds';
		return { heading: `poses: ${what}, of ${found} animations`, png: await sheet(cells, 8, 200), lines };
	}

	private async moments(clips: { what: string; alike: number }[], k: Case) {
		// Room for raised arms, and below the floor: who sits has the seat there.
		const [width, height] = [160, 240];
		const { view } = await this.showCell({ figure: 'mannequin', zoom: 0.95, ...k, size: [width, height], motion: undefined }, []);
		// All at once: reading them is most of the wait.
		const lengths = await Promise.all(clips.map(({ what }) => view.durationOf(what).catch(() => null)));
		const cells: { label: string; png?: string }[] = [];
		const lines: string[] = [];
		for (const [i, { what, alike }] of clips.entries()) {
			const [n, length] = [i + 1, lengths[i]];
			const like = alike ? `, ${alike} more like it` : '';
			lines.push(`${String(n).padStart(3)}  ${what}  ${length === null ? 'cannot be read' : length ? `${length.toFixed(1)} s` : 'a pose'}${like}`);
			if (length === null) {
				cells.push({ label: `${n}  ${clipName(what)}` });
				continue;
			}
			await view.play(what);
			const strip = document.createElement('canvas');
			Object.assign(strip, { width: width * 3, height });
			const g = strip.getContext('2d')!;
			for (const [at, part] of (length ? [0.15, 0.5, 0.85] : [0]).entries()) {
				view.hold(length * part);
				view.render();
				g.drawImage(view.canvas, at * width, 0, width, height);
			}
			cells.push({ label: `${n}  ${clipName(what)}  ${length ? `${length.toFixed(1)} s` : 'a pose'}`, png: base64(strip) });
		}
		await view.play(null);
		return { png: await sheet(cells, 4, width * 3), lines };
	}

	/** The case's `clip` as a file in base64, and what it came to. */
	async clip(k: Case, encoder: ClipEncoder) {
		if (!k.clip) throw new Error('the case has no "clip"');
		const target = TARGETS.find((t) => t.id === (k.clip!.target ?? 'any'));
		if (!target) throw new Error(`no target: ${k.clip.target}, but ${TARGETS.map((t) => t.id).join(', ')}`);
		const start = performance.now();
		const log: string[] = [];
		const { view } = await this.showCell({ figure: 'character', ...k }, log);
		const steps = await Promise.all(
			k.clip.steps.map(async (s) => ({ over: null, start: 0, blend: 0.3, length: (await view.durationOf(s.clip, s.over)) || 2, ...s }))
		);
		await view.playChain({ steps, looped: k.clip.looped ?? true });
		const { bytes, ...made } = await makeClip(
			view,
			{
				format: k.clip.format ?? target.formats[0],
				size: k.clip.pixels ?? target.sizes[0],
				maxBytes: target.maxBytes,
				maxFps: target.maxFps,
				background: k.clip.background ?? null,
				outline: k.clip.outline ?? false
			},
			encoder
		);
		return { ...made, extension: FORMATS[made.format].extension, kilobytes: Math.round(bytes.length / 1000), ms: Math.round(performance.now() - start), log, file: toBase64(bytes) };
	}
}
