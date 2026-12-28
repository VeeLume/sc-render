// A saved character's face. The head, eyes and teeth bring their own offsets
// per vertex (`PartLook.shapes`); hair, brows, lashes and whatever else the head
// carries follow its surface, as the game's wrap deformer has them do. The
// weighting is StarBreaker's (`wrap.rs`): the 16 nearest head vertices, each by
// ((R - r) / (R r))^2 with R the distance of the next one.
import type { MeshShape } from './types';

const NEIGHBOURS = 16;
/** Stretches of the tree no longer than this are looked through one by one. */
const LEAF = 8;
/** Meshes a head keeps the moves of: more than it carries at once. */
const KEPT = 16;

/** How the space around a head moves with its face. */
export class FaceField {
	/**
	 * The head's vertices as a k-d tree: the middle of any stretch splits the
	 * rest of it along x, y or z in turn.
	 */
	private readonly tree: Uint32Array;
	/** Where they are, in the tree's order. */
	private readonly points: Float32Array;
	/** The nearest vertices found so far and their squared distances, nearest first. */
	private readonly found = new Uint32Array(NEIGHBOURS + 1);
	private readonly far = new Float64Array(NEIGHBOURS + 1);
	/** What has followed it, by file. */
	private readonly followed = new Map<string, Float32Array>();

	/** `base`: the head's vertices before the face; `offsets`: how each moves (none for `followedBy` alone). */
	constructor(
		base: Float32Array,
		private readonly offsets: ArrayLike<number> = []
	) {
		this.tree = Uint32Array.from({ length: base.length / 3 }, (_, v) => v);
		const split = (from: number, to: number, axis: number) => {
			if (to - from <= LEAF) return;
			this.tree.subarray(from, to).sort((a, b) => base[a * 3 + axis] - base[b * 3 + axis]);
			const middle = (from + to) >> 1;
			split(from, middle, (axis + 1) % 3);
			split(middle + 1, to, (axis + 1) % 3);
		};
		split(0, this.tree.length, 0);
		this.points = new Float32Array(base.length);
		this.tree.forEach((v, i) => this.points.set(base.subarray(v * 3, v * 3 + 3), i * 3));
	}

	private search(x: number, y: number, z: number, from: number, to: number, axis: number) {
		if (to - from <= LEAF) return this.look(x, y, z, from, to);
		const middle = (from + to) >> 1;
		const side = (axis === 0 ? x : axis === 1 ? y : z) - this.points[middle * 3 + axis];
		const next = (axis + 1) % 3;
		if (side < 0) this.search(x, y, z, from, middle, next);
		else this.search(x, y, z, middle + 1, to, next);
		if (side * side >= this.far[NEIGHBOURS]) return;
		this.look(x, y, z, middle, middle + 1);
		if (side < 0) this.search(x, y, z, middle + 1, to, next);
		else this.search(x, y, z, from, middle, next);
	}

	/** Keep what is near enough of the tree from `from` to `to`. */
	private look(x: number, y: number, z: number, from: number, to: number) {
		const { tree, points, found, far } = this;
		for (let at = from; at < to; at++) {
			const dx = x - points[at * 3];
			const dy = y - points[at * 3 + 1];
			const dz = z - points[at * 3 + 2];
			const d = dx * dx + dy * dy + dz * dz;
			if (d >= far[NEIGHBOURS]) continue;
			let i = NEIGHBOURS;
			for (; i > 0 && far[i - 1] > d; i--) {
				far[i] = far[i - 1];
				found[i] = found[i - 1];
			}
			far[i] = d;
			found[i] = tree[at];
		}
	}

	/** How each of `positions`, the mesh `geometry`, moves. Kept for the next show: other clothes leave the hair as it is. */
	follow(geometry: string, positions: Float32Array): Float32Array {
		let moves = this.followed.get(geometry);
		// Another length: the file changed under its name.
		if (moves?.length !== positions.length) {
			moves = this.moves(positions);
			if (this.followed.size >= KEPT) this.followed.clear();
			this.followed.set(geometry, moves);
		}
		return moves;
	}

	private moves(positions: Float32Array): Float32Array {
		const { found, offsets } = this;
		const out = new Float32Array(positions.length);
		const weights = new Float64Array(Math.min(NEIGHBOURS, this.tree.length));
		const first = firstAt(positions);
		for (let p = 0; p < positions.length; p += 3) {
			const known = first[p / 3] * 3;
			if (known < p) {
				out.copyWithin(p, known, known + 3);
				continue;
			}
			this.near(positions[p], positions[p + 1], positions[p + 2], weights);
			for (let i = 0; i < weights.length; i++) for (let k = 0; k < 3; k++) out[p + k] += weights[i] * offsets[found[i] * 3 + k];
		}
		return out;
	}

	/** Look up the vertices that move a point (`found`), and how much each does. */
	private near(x: number, y: number, z: number, weights: Float64Array) {
		const { far } = this;
		const count = weights.length;
		far.fill(Infinity);
		this.search(x, y, z, 0, this.tree.length, 0);
		const radius = Math.sqrt(far[NEIGHBOURS]);
		let sum = 0;
		for (let i = 0; i < count; i++) {
			const d = Math.max(Math.sqrt(far[i]), 1e-7);
			weights[i] = radius === Infinity ? 1 / (d * d) : ((radius - d) / (radius * d)) ** 2;
			sum += weights[i];
		}
		for (let i = 0; i < count; i++) weights[i] = sum > 0 ? weights[i] / sum : 1 / count;
	}

	/**
	 * How `positions` follow the head from moment to moment, its vertices going
	 * as far as `reach` says: those that may move by more than `still`; `null`
	 * for none.
	 */
	followedBy(positions: Float32Array, reach: Float32Array, still: number): Followed | null {
		const count = Math.min(NEIGHBOURS, this.tree.length);
		const weights = new Float64Array(count);
		// The nearest have nearly all the say, and this is worked out anew for every frame.
		const kept = Math.min(8, count);
		const [vertices, from, much]: number[][] = [[], [], []];
		for (let v = 0; v < positions.length / 3; v++) {
			this.near(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], weights);
			if (weights.reduce((sum, w, i) => sum + w * reach[this.found[i]], 0) <= still) continue;
			vertices.push(v);
			let sum = 0;
			for (let i = 0; i < kept; i++) sum += weights[i];
			for (let i = 0; i < kept; i++) {
				from.push(this.found[i]);
				much.push(weights[i] / sum);
			}
		}
		return vertices.length ? { vertices: Uint32Array.from(vertices), from: Uint32Array.from(from), much: Float32Array.from(much) } : null;
	}
}

/** The vertices of a mesh that follow a head: which of the head's move each, and how much. */
export interface Followed {
	vertices: Uint32Array;
	/** As many for each vertex, one vertex after the other; `much` likewise. */
	from: Uint32Array;
	much: Float32Array;
}

/** Put what follows into `to`: `rest` moved by the head's `offsets`. */
export function moveFollowed({ vertices, from, much }: Followed, rest: Float32Array, offsets: Float32Array, to: Float32Array) {
	const count = from.length / vertices.length;
	for (let i = 0; i < vertices.length; i++) {
		const v = vertices[i] * 3;
		let x = rest[v];
		let y = rest[v + 1];
		let z = rest[v + 2];
		for (let n = i * count; n < (i + 1) * count; n++) {
			const w = much[n];
			const o = from[n] * 3;
			x += w * offsets[o];
			y += w * offsets[o + 1];
			z += w * offsets[o + 2];
		}
		to[v] = x;
		to[v + 1] = y;
		to[v + 2] = z;
	}
}

/** For every vertex the first one at its place: along a texture seam there are several. */
function firstAt(positions: Float32Array): Uint32Array {
	const first = new Uint32Array(positions.length / 3);
	// A hash table, twice as large as it must be; a string per vertex as the key of a `Map` took ten times as long.
	const last = 2 ** Math.ceil(Math.log2(first.length * 2 + 1)) - 1;
	const table = new Int32Array(last + 1).fill(-1);
	for (let v = 0; v < first.length; v++) {
		const x = positions[v * 3];
		const y = positions[v * 3 + 1];
		const z = positions[v * 3 + 2];
		let at = (Math.imul(x * 1e6, 73856093) ^ Math.imul(y * 1e6, 19349663) ^ Math.imul(z * 1e6, 83492791)) & last;
		for (; table[at] >= 0; at = (at + 1) & last) {
			const o = table[at] * 3;
			if (positions[o] === x && positions[o + 1] === y && positions[o + 2] === z) break;
		}
		if (table[at] < 0) table[at] = v;
		first[v] = table[at];
	}
	return first;
}

/** The offsets of the mesh `geometry`: its own shape, else what the field says. */
export function faceOffsets(geometry: string, positions: Float32Array, shapes: MeshShape[], field: FaceField): ArrayLike<number> {
	const own = shapes.find((s) => s.geometry === geometry.toLowerCase());
	return own && own.offsets.length === positions.length ? own.offsets : field.follow(geometry, positions);
}

/**
 * `positions` moved, and `normals` turned as far as the surface turned: the
 * difference between its smooth normals before and after.
 */
export function moveVertices(
	positions: Float32Array,
	normals: Float32Array<ArrayBuffer> | null,
	indices: Uint32Array,
	offsets: ArrayLike<number>
): { positions: Float32Array<ArrayBuffer>; normals: Float32Array<ArrayBuffer> | null } {
	const moved = Float32Array.from(positions, (p, i) => p + offsets[i]);
	if (!normals) return { positions: moved, normals };
	const turned = new Float32Array(normals.length);
	new TurningNormals(positions, normals, indices).turn(moved, turned);
	return { positions: moved, normals: turned };
}

/** A mesh's normals, turned as far as its surface turned from where it was. */
export class TurningNormals {
	/** Vertices split along a texture seam share their normal. */
	private readonly same: Uint32Array;
	private readonly before: Float32Array;

	constructor(
		positions: Float32Array,
		readonly rest: Float32Array,
		private readonly indices: Uint32Array
	) {
		this.same = firstAt(positions);
		this.before = smoothNormals(positions, indices, this.same);
	}

	/** Into `to`, for the surface at `moved`. */
	turn(moved: Float32Array, to: Float32Array) {
		const { same, before, rest } = this;
		const after = smoothNormals(moved, this.indices, same);
		for (let v = 0; v < same.length; v++) {
			const [i, o] = [v * 3, same[v] * 3];
			const x = rest[i] + after[o] - before[o];
			const y = rest[i + 1] + after[o + 1] - before[o + 1];
			const z = rest[i + 2] + after[o + 2] - before[o + 2];
			const length = Math.hypot(x, y, z) || 1;
			to[i] = x / length;
			to[i + 1] = y / length;
			to[i + 2] = z / length;
		}
	}
}

function smoothNormals(p: Float32Array, indices: Uint32Array, same: Uint32Array): Float32Array {
	const out = new Float32Array(p.length);
	for (let t = 0; t + 2 < indices.length; t += 3) {
		const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
		const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
		const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
		const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
		for (const i of [a, b, c]) for (let k = 0; k < 3; k++) out[same[i / 3] * 3 + k] += n[k];
	}
	for (let v = 0; v < out.length; v += 3) {
		const length = Math.hypot(out[v], out[v + 1], out[v + 2]) || 1;
		for (let k = 0; k < 3; k++) out[v + k] /= length;
	}
	return out;
}
