// A saved character's face. The head, eyes and teeth bring their own offsets
// per vertex (`PartLook.shapes`); hair, brows, lashes and whatever else the head
// carries follow its surface, as the game's wrap deformer has them do. The
// weighting is StarBreaker's (`wrap.rs`): the 16 nearest head vertices, each by
// ((R - r) / (R r))^2 with R the distance of the next one.
import type { MeshShape } from './types';

const NEIGHBOURS = 16;

/** How the space around a head moves with its face. */
export class FaceField {
	/**
	 * The head's vertices as a k-d tree: the middle of any stretch splits the
	 * rest of it along x, y or z in turn.
	 */
	private readonly tree: Uint32Array;
	/** The nearest vertices found so far and their squared distances, nearest first. */
	private readonly found = new Uint32Array(NEIGHBOURS + 1);
	private readonly far = new Float64Array(NEIGHBOURS + 1);

	/** `base`: the head's vertices before the face; `offsets`: how each moves. */
	constructor(
		private readonly base: Float32Array,
		private readonly offsets: ArrayLike<number>
	) {
		this.tree = Uint32Array.from({ length: base.length / 3 }, (_, v) => v);
		const split = (from: number, to: number, axis: number) => {
			if (to - from < 2) return;
			this.tree.subarray(from, to).sort((a, b) => base[a * 3 + axis] - base[b * 3 + axis]);
			const middle = (from + to) >> 1;
			split(from, middle, (axis + 1) % 3);
			split(middle + 1, to, (axis + 1) % 3);
		};
		split(0, this.tree.length, 0);
	}

	private search(at: ArrayLike<number>, p: number, from: number, to: number, axis: number) {
		if (from >= to) return;
		const { base, found, far } = this;
		const middle = (from + to) >> 1;
		const v = this.tree[middle];
		const dx = at[p] - base[v * 3];
		const dy = at[p + 1] - base[v * 3 + 1];
		const dz = at[p + 2] - base[v * 3 + 2];
		const d = dx * dx + dy * dy + dz * dz;
		if (d < far[NEIGHBOURS]) {
			let i = NEIGHBOURS;
			for (; i > 0 && far[i - 1] > d; i--) {
				far[i] = far[i - 1];
				found[i] = found[i - 1];
			}
			far[i] = d;
			found[i] = v;
		}
		const side = axis === 0 ? dx : axis === 1 ? dy : dz;
		const next = (axis + 1) % 3;
		if (side < 0) this.search(at, p, from, middle, next);
		else this.search(at, p, middle + 1, to, next);
		if (side * side >= far[NEIGHBOURS]) return;
		if (side < 0) this.search(at, p, middle + 1, to, next);
		else this.search(at, p, from, middle, next);
	}

	/** How each of `positions` moves. */
	follow(positions: Float32Array): Float32Array {
		const { found, far, offsets } = this;
		const out = new Float32Array(positions.length);
		const count = Math.min(NEIGHBOURS, this.tree.length);
		const weights = new Float64Array(count);
		for (let p = 0; p < positions.length; p += 3) {
			far.fill(Infinity);
			this.search(positions, p, 0, this.tree.length, 0);
			const radius = Math.sqrt(far[NEIGHBOURS]);
			let sum = 0;
			for (let i = 0; i < count; i++) {
				const d = Math.max(Math.sqrt(far[i]), 1e-7);
				weights[i] = radius === Infinity ? 1 / (d * d) : ((radius - d) / (radius * d)) ** 2;
				sum += weights[i];
			}
			for (let i = 0; i < count; i++) {
				const w = sum > 0 ? weights[i] / sum : 1 / count;
				for (let k = 0; k < 3; k++) out[p + k] += w * offsets[found[i] * 3 + k];
			}
		}
		return out;
	}
}

/** The offsets of the mesh `geometry`: its own shape, else what the field says. */
export function faceOffsets(geometry: string, positions: Float32Array, shapes: MeshShape[], field: FaceField): ArrayLike<number> {
	const own = shapes.find((s) => s.geometry === geometry.toLowerCase());
	return own && own.offsets.length === positions.length ? own.offsets : field.follow(positions);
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
	// Vertices split along a texture seam share their normal.
	const seam = new Map<string, number>();
	const same = new Uint32Array(positions.length / 3);
	for (let v = 0; v < same.length; v++) {
		const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`;
		if (!seam.has(key)) seam.set(key, v);
		same[v] = seam.get(key)!;
	}
	const before = smoothNormals(positions, indices, same);
	const after = smoothNormals(moved, indices, same);
	const turned = new Float32Array(normals.length);
	for (let v = 0; v < same.length; v++) {
		const n = [0, 1, 2].map((k) => normals[v * 3 + k] + after[same[v] * 3 + k] - before[same[v] * 3 + k]);
		const length = Math.hypot(n[0], n[1], n[2]) || 1;
		for (let k = 0; k < 3; k++) turned[v * 3 + k] = n[k] / length;
	}
	return { positions: moved, normals: turned };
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
