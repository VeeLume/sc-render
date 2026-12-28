// Finds animations by how the body is in them (`lab-catalog/src/poses.rs`):
// all kinds there are, those most like a pose, those with a hand at the face.
import * as THREE from 'three';
import type { PosedBone } from '@veelume/sc-render';
import { kindOf } from './find';

/** The moments of all animations of a body; places in millimetres, from below the hips as the body faces. */
export interface PoseIndex {
	clips: string[];
	points: string[];
	/** Of every moment. */
	clip: Uint32Array;
	seconds: Float32Array;
	/** Degrees the body is turned to its left. */
	turned: Int16Array;
	places: Int16Array;
}

/** As `lab-serve` has it (`PoseIndex::bytes`). */
export function readIndex(info: { clips: string[]; points: string[]; moments: number }, buffer: ArrayBuffer): PoseIndex {
	const n = info.moments;
	return {
		clips: info.clips,
		points: info.points,
		clip: new Uint32Array(buffer, 0, n),
		seconds: new Float32Array(buffer, n * 4, n),
		turned: new Int16Array(buffer, n * 8, n),
		places: new Int16Array(buffer, n * 10)
	};
}

/** Metres from the head's bone to the middle of the face, as in the index. */
const FACE = new THREE.Vector3(0, 0.1, 0.05);

/** A figure's places as the index has them. */
export function placesOf(bones: Map<string, PosedBone>, points: string[]): Float32Array {
	const place = (name: string) => new THREE.Vector3().setFromMatrixPosition(bones.get(name)!.at);
	const [hips, left, right] = ['hips', 'leftupleg', 'rightupleg'].map(place);
	const across = right.sub(left);
	const turned = Math.hypot(across.x, across.y) < 0.03 ? 0 : Math.atan2(across.y, across.x);
	const up = new THREE.Vector3(0, 0, 1);
	const out = new Float32Array(points.length * 3);
	points.forEach((name, i) => {
		let p: THREE.Vector3;
		if (name === 'face') {
			const { at, bind } = bones.get('head')!;
			const turn = new THREE.Quaternion().setFromRotationMatrix(at).multiply(new THREE.Quaternion().setFromRotationMatrix(bind!).invert());
			p = FACE.clone().applyQuaternion(turn).add(place('head'));
		} else p = place(name);
		p.setX(p.x - hips.x).setY(p.y - hips.y).applyAxisAngle(up, -turned);
		p.multiplyScalar(1000).toArray(out, i * 3);
	});
	return out;
}

/** What `near` can name, and the points that are it; `hand` and the like are either side's. */
const NAMES: Record<string, string[]> = {
	face: ['face'],
	head: ['head'],
	neck: ['neck'],
	chest: ['spine3'],
	hips: ['hips'],
	...Object.fromEntries(
		Object.entries({ shoulder: 'arm', elbow: 'forearm', wrist: 'hand', hand: 'handmiddle1', knee: 'leg', foot: 'foot', toes: 'toe' }).flatMap(([name, bone]) => [
			[name, [`left${bone}`, `right${bone}`]],
			...['left', 'right'].map((side) => [`${side} ${name}`, [side + bone]])
		])
	)
};
/** Metres that count as near: from the knuckles to the middle of a face it is no less than 0.1 in most. */
const NEAR = 0.18;

/** "right hand, face; left hand, hips, 0.3": the places to be near each other, and how near. */
function nearness(text: string, index: PoseIndex): (moment: number) => boolean {
	const all = text.split(';').map((t) => t.trim()).filter(Boolean).map((pair) => {
		let [a, b, far = String(NEAR)] = pair.split(',').map((p) => p.trim().toLowerCase());
		if (a === 'floor') [a, b] = [b, a];
		const points = (name: string) => {
			if (!NAMES[name]) throw new Error(`near: no ${name}. There are ${Object.keys(NAMES).join(', ')} and floor`);
			return NAMES[name].map((p) => index.points.indexOf(p) * 3);
		};
		if (!b || !(+far > 0)) throw new Error(`near: "${pair}" is not two places, or two and the metres between them`);
		return { a: points(a), b: b === 'floor' ? null : points(b), far: +far * 1000 };
	});
	const { places, points } = index;
	const stride = points.length * 3;
	return (m) =>
		all.every(({ a, b, far }) =>
			a.some((i) => {
				const p = m * stride + i;
				if (!b) return places[p + 2] < far;
				return b.some((k) => {
					const q = m * stride + k;
					return i !== k && Math.hypot(places[p] - places[q], places[p + 1] - places[q + 1], places[p + 2] - places[q + 2]) < far;
				});
			})
		);
}

const ARMS = /^(left|right)(forearm|hand|handmiddle1)$/;
const LEGS = /^((left|right)(leg|foot|toe)|hips)$/;
/** What a pose is compared by: the points, and the one they are measured from. */
const BY: Record<string, { of: (point: string) => boolean; from?: string }> = {
	all: { of: () => true },
	// However the back is bent.
	arms: { of: (p) => ARMS.test(p), from: 'spine3' },
	legs: { of: (p) => LEGS.test(p) },
	upper: { of: (p) => !LEGS.test(p), from: 'spine3' }
};

export interface Moment {
	clip: string;
	seconds: number;
	turned: number;
	/** Other animations that this stands for, or for the kinds there are the moments in them. */
	alike: number;
	/** Centimetres the points are off on average, from the pose asked for. */
	off?: number;
}

export interface Search {
	/** Only animations that this says yes to, by path. */
	named?: (clip: string) => boolean;
	near?: string;
	/** As `placesOf` has them. */
	like?: Float32Array;
	/** One of `all`, `arms`, `legs` and `upper`. */
	by?: string;
	limit: number;
	/** Skips this many. */
	from?: number;
}

/** With `like` the nearest first, one of each kind; else poses as different as there are, from standing to lying. */
export function search(index: PoseIndex, { named, near, like, by = 'all', limit, from = 0 }: Search): { found: number; moments: Moment[] } {
	const how = BY[by];
	if (!how) throw new Error(`by: ${Object.keys(BY).join(', ')}`);
	const wanted = index.clips.map((c) => !named || named(c));
	const close = near ? nearness(near, index) : () => true;
	const hits: number[] = [];
	for (let m = 0; m < index.clip.length; m++) if (wanted[index.clip[m]] && close(m)) hits.push(m);

	const stride = index.points.length * 3;
	const own = index.points.flatMap((p, i) => (how.of(p) ? [i * 3] : []));
	const origin = how.from ? index.points.indexOf(how.from) * 3 : -1;
	const size = own.length * 3;
	const hips = index.points.indexOf('hips') * 3;
	const vector = (places: ArrayLike<number>, at: number, to: Float32Array, o: number) => {
		const from = origin < 0 ? hips : origin;
		for (const [i, p] of own.entries()) {
			for (let k = 0; k < 3; k++) to[o + i * 3 + k] = places[at + p + k] - places[at + from + k];
			// Who climbs, flies or sits in a ship is no other pose for being higher up.
			if (p === hips && origin < 0) to[o + i * 3 + 2] = Math.min(places[at + p + 2], STANDS);
		}
	};
	const vectors = new Float32Array(hits.length * size);
	hits.forEach((m, i) => vector(index.places, m * stride, vectors, i * size));
	/** Squared, all points together. */
	const apart = (i: number, to: Float32Array, o = 0) => {
		let sum = 0;
		for (let k = 0; k < size; k++) sum += (vectors[i * size + k] - to[o + k]) ** 2;
		return sum;
	};
	const moment = (i: number): Moment => {
		const m = hits[i];
		return { clip: index.clips[index.clip[m]], seconds: index.seconds[m], turned: index.turned[m], alike: 0 };
	};
	const found = new Set(hits.map((m) => index.clip[m])).size;

	if (like) {
		const target = new Float32Array(size);
		vector(like, 0, target, 0);
		const off = hits.map((_, i) => apart(i, target));
		const kinds = new Map<string, Moment & { clips: Set<string> }>();
		for (const i of hits.map((_, i) => i).sort((a, b) => off[a] - off[b])) {
			const here = moment(i);
			const kind = kindOf(here.clip);
			const known = kinds.get(kind);
			if (known) known.clips.add(here.clip);
			else kinds.set(kind, { ...here, off: Math.sqrt(off[i] / own.length) / 10, clips: new Set([here.clip]) });
		}
		const all = [...kinds.values()].map(({ clips, ...m }) => ({ ...m, alike: clips.size - 1 }));
		return { found, moments: all.slice(from, from + limit) };
	}

	// Starts far from each other, but where there are many rather than at the
	// oddest one, then the middles of what is nearest to each.
	const count = Math.min(limit, hits.length);
	const middles = new Float32Array(count * size);
	const nearest = new Float32Array(hits.length).fill(Infinity);
	const group = new Uint16Array(hits.length);
	const odd = own.length * ODD ** 2;
	let next = 0;
	for (let c = 0; c < count; c++) {
		middles.set(vectors.subarray(next * size, (next + 1) * size), c * size);
		let sum = 0;
		for (let i = 0; i < hits.length; i++) sum += nearest[i] = Math.min(nearest[i], apart(i, middles, c * size), odd);
		// The same ones every time: the golden ratio strews evenly.
		let left = (((c + 1) * 0.618034) % 1) * sum;
		for (next = 0; next < hits.length - 1 && (left -= nearest[next]) > 0; next++);
	}
	const typical = new Int32Array(count);
	const sizes = new Uint32Array(count);
	for (let round = 0; round < ROUNDS; round++) {
		const best = new Float32Array(count).fill(Infinity);
		const sums = new Float64Array(count * size);
		sizes.fill(0);
		for (let i = 0; i < hits.length; i++) {
			let least = Infinity;
			for (let c = 0; c < count; c++) {
				const d = apart(i, middles, c * size);
				if (d < least) [least, group[i]] = [d, c];
			}
			const c = group[i];
			if (least < best[c]) [best[c], typical[c]] = [least, i];
			sizes[c]++;
			for (let k = 0; k < size; k++) sums[c * size + k] += vectors[i * size + k];
		}
		for (let k = 0; k < middles.length; k++) middles[k] = sums[k] / (sizes[Math.floor(k / size)] || 1);
	}
	const face = index.points.indexOf('face') * 3 + 2;
	const kinds = [...sizes.keys()].filter((c) => sizes[c]);
	kinds.sort((a, b) => index.places[hits[typical[b]] * stride + face] - index.places[hits[typical[a]] * stride + face]);
	return { found, moments: kinds.map((c) => ({ ...moment(typical[c]), alike: sizes[c] - 1 })) };
}

const ROUNDS = 6;
/** Millimetres the hips are above the ground at most, and that a point is off in a pose as unlike another as can be. */
const STANDS = 1100;
const ODD = 400;
