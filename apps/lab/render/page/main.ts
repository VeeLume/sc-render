// What `render.mjs` calls: `lab.shot` draws one case and holds it still.
// `@veelume/sc-render` is the package of the working tree or of a commit.
import * as THREE from 'three';
import * as sc from '@veelume/sc-render';
import type { ChildSpec, HangarShip, InventoryNode, ItemSummary, ShipSummary, TryOn } from '../../src/lib/bindings';
import { command, source } from './source';
import { base64, diff, sheet } from './pictures';
import { SPHERES, madeUp, sphere } from './spheres';

/** What to draw: an item, a figure or a ship, and how. */
interface Case {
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
	/** `false`: a character looks ahead, not at the viewer. */
	look?: boolean;
	/** `Cell.setView`. */
	turn?: number;
	zoom?: number;
	pan?: [number, number];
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
}

/** As the lab shows an item. */
const LIGHT: sc.CellOptions = { lightScale: 2, ambient: 0.15, toneMap: 'linear', rimScale: 1, env: 2 };

const spheresOnly = new URLSearchParams(location.search).has('spheres');
let cell: sc.Cell | null = null;
let ship: sc.ShipView | null = null;

/** What a case needs and this machine does not have. */
class Missing extends Error {}

/** A canvas of its own for each view: a disposed one has lost its context. */
function canvas(): HTMLCanvasElement {
	const c = document.createElement('canvas');
	document.body.replaceChildren(c);
	return c;
}

/** Ask a file of the player's only once, and say so when there is none. */
function once<T>(name: string): () => Promise<T> {
	let answer: Promise<T> | undefined;
	return () =>
		(answer ??= command<T | null>(name).then(
			(v) => {
				if (!v) throw new Missing(`no ${name}`);
				return v;
			},
			(e: Error) => {
				throw /no inventory dump/.test(e.message) ? new Missing('no inventory dump') : e;
			}
		));
}
const inventory = once<InventoryNode[]>('inventory');
const player = once<InventoryNode>('character');

const attached = (n: InventoryNode): ChildSpec[] =>
	n.attached.flatMap((c) => (c.port && c.guid ? [{ port: c.port, guid: c.guid, children: attached(c) }] : []));
const everything = (nodes: InventoryNode[]): InventoryNode[] => nodes.flatMap((n) => [n, ...everything(n.attached), ...everything(n.contents)]);

/** The one that is called exactly so, else the first whose label has the words. */
function named<T extends { label: string; record: string | null }>(all: T[], name: string): T | undefined {
	const wanted = name.toLowerCase();
	return (
		all.find((x) => x.record?.toLowerCase() === wanted) ??
		all.find((x) => x.label.toLowerCase() === wanted) ??
		all.find((x) => x.label.toLowerCase().includes(wanted) || x.record?.toLowerCase().includes(wanted))
	);
}

async function guidOf(item: string): Promise<string> {
	if (/^[0-9a-f-]{36}$/i.test(item)) return item;
	const hit = named(await command<ItemSummary[]>('search_items', { query: item }), item);
	if (!hit) throw new Error(`no item: ${item}`);
	return hit.guid;
}

async function sceneOf(k: Case, shape: number, log: string[]): Promise<{ scene: sc.SceneItem; looks?: sc.Looks }> {
	const body = k.body ?? 'Female';
	if (k.sphere) return { scene: sphere(k.sphere) };
	if (k.item) return { scene: await command('item_scene', { guid: await guidOf(k.item), body }) };
	if (k.inventory) {
		const node = named(everything(await inventory()).filter((n) => n.guid), k.inventory);
		if (!node) throw new Missing(`not in the inventory: ${k.inventory}`);
		return { scene: await command('item_scene', { guid: node.guid, children: attached(node), body }) };
	}
	if (!k.figure) throw new Error('a case names an item, inventory, figure, ship or sphere');
	let character: ChildSpec | null = null;
	let looks: sc.Looks | undefined;
	if (k.figure === 'character') {
		const node = await player();
		character = { port: '', guid: node.guid!, children: attached(node) };
		const [file] = await command<{ path: string }[]>('character_files');
		if (file) {
			const { parts, notes } = await command<{ parts: sc.PartLook[]; notes: string[] }>('character_look', { path: file.path });
			log.push(...notes);
			looks = new Map(parts.map((p) => [p.item, p]));
		}
	}
	const worn = await Promise.all((k.worn ?? []).map(guidOf));
	const { scene } = await command<TryOn>('try_on', { body, character, worn });
	// As wide as the canvas allows, within what suits a figure.
	return { scene: { ...scene, aspect: Math.min(3 / 4, Math.max(0.35, shape)) }, looks };
}

async function showCell(k: Case, log: string[]) {
	ship?.dispose();
	ship = null;
	const [width, height] = k.size ?? [800, 800];
	const stage = k.stage ? sc.STAGES.find((s) => s.name.toLowerCase().includes(k.stage!.toLowerCase())) : null;
	if (stage === undefined) throw new Error(`no stage: ${k.stage}`);
	const { scene, looks } = await sceneOf(k, width / height, log);
	const view = (cell ??= new sc.Cell(canvas(), spheresOnly ? madeUp : source));
	view.lookAtViewer(k.look ?? true);
	view.hold(k.time ?? 0);
	// Before `show`: a stage's exposure is measured there, once.
	view.resize(width, height, 1);
	view.through(k.camera ?? null);
	log.push(...(await view.setStage(stage)));
	await view.play(k.motion ?? null, k.over ?? null);
	log.push(...(await view.show(scene, LIGHT, false, looks)));
	view.setView({ turn: k.turn, zoom: k.zoom, pan: k.pan });
	return { view, picture: k.capture ? view.capture(k.capture) : view.canvas };
}

async function showShip(k: Case, log: string[]) {
	cell?.dispose();
	cell = null;
	ship?.dispose();
	const [width, height] = k.size ?? [1280, 720];
	const hit = named(await command<ShipSummary[]>('list_ships'), k.ship!);
	if (!hit) throw new Error(`no ship: ${k.ship}`);
	const { scene } = await command<HangarShip>('ship_view', { guid: hit.guid });
	const c = canvas();
	// The holo picks its detail by the size it is seen at.
	Object.assign(c.style, { width: `${width}px`, height: `${height}px` });
	const view = (ship = new sc.ShipView(c, source, { mode: k.mode ?? 'holo', detail: k.detail ?? 'auto' }));
	view.resize(width, height, 1);
	if (k.location) await view.setLocation(await command<sc.Location>('location', { id: k.location }));
	log.push(...(await view.show(scene)));
	if (k.from) view.lookFrom(k.from);
	await view.settled();
	view.render();
	return { view, picture: c };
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

async function shot(k: Case) {
	const start = performance.now();
	const log: string[] = [];
	try {
		const { view, picture } = await (k.ship ? showShip(k, log) : showCell(k, log));
		const png = base64(picture);
		return {
			png,
			size: [picture.width, picture.height],
			ms: Math.round(performance.now() - start),
			stats: view.stats(),
			frame: k.frames ? time(view, k.frames) : undefined,
			errors: log.filter((l) => /shader error|not drawn|^face:/.test(l)),
			log
		};
	} catch (e) {
		if (e instanceof Missing) return { skipped: e.message, errors: [] };
		throw e;
	}
}

/** The graphics card and browser in use. */
function graphics(): string {
	const gl = document.createElement('canvas').getContext('webgl2');
	const info = gl?.getExtension('WEBGL_debug_renderer_info');
	const card = gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'no WebGL 2';
	gl?.getExtension('WEBGL_lose_context')?.loseContext();
	return `${card}\n${navigator.userAgent.match(/(Edg|Chrome)\/[\d.]+$/)?.[0] ?? navigator.userAgent}`;
}

const lab = {
	shot,
	diff,
	sheet,
	graphics,
	spheres: SPHERES,
	// For scripts (`render.mjs script`).
	command,
	source,
	three: THREE,
	sc,
	get cell() {
		return cell;
	},
	get ship() {
		return ship;
	}
};
Object.assign(globalThis, { lab });
