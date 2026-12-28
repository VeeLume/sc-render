// A face animation on a figure's head (`Cell.playFace`). The game's expression
// rig moves the head's bones, and corrects its surface on top of them; Rust
// works both out (`FaceMotion`). Eyes and teeth go with their bones. What lies
// on the skin (brows, lashes, a beard) also follows the head's surface, as it
// does for the shape of a face.
import * as THREE from 'three';
import { FaceField, type Followed, TurningNormals, moveFollowed } from './face';
import type { FaceMotion } from './types';

/** Meshes of a head that only their bones move. */
const STIFF = /_(eyes|teeth)\.skin$/;
/** Metres: what follows the head's surface by less is left where it is, most of the hair above all. */
const STILL = 1e-4;

/** A mesh with bones of a face, as it was drawn at rest. */
export interface FaceMesh {
	geometry: string;
	position: THREE.BufferAttribute;
	normal: THREE.BufferAttribute | null;
	indices: Uint32Array;
}

/** One being moved. */
interface Surface {
	mesh: FaceMesh;
	rest: Float32Array;
	/** The head's: where its bones bring it, and how its normals turn with it. */
	skin?: HeadSkin;
	normals?: TurningNormals;
	/** Another's: which vertices of the head move which of its own. */
	by?: Followed;
}

/** The expression on a figure's face. */
export class Expression {
	private readonly meshes: FaceMesh[] = [];
	private playing: { motion: FaceMotion; surfaces: Surface[]; offsets: Float32Array; moves: Map<string, THREE.Matrix4> } | null = null;
	/** The frame the meshes are in; -1 at rest. */
	private frame = -1;

	add(mesh: FaceMesh) {
		if (!STIFF.test(mesh.geometry)) this.meshes.push(mesh);
	}

	/**
	 * Put the surfaces where `motion` has them at `frame`, a fraction included,
	 * or back to rest. Returns how the bones have moved there, by lower-case
	 * name: in model space as if the figure stood in its bind pose.
	 */
	show(motion: FaceMotion | null, frame = 0): Map<string, THREE.Matrix4> | null {
		if (motion !== this.playing?.motion) this.still();
		// Kept ready: a capture asks for the face at rest in between.
		if (!motion) return null;
		if (motion !== this.playing?.motion) this.playing = this.prepare(motion);
		const { playing } = this;
		if (!playing) return null;
		frame = THREE.MathUtils.clamp(frame, 0, motion.frames - 1);
		if (frame === this.frame) return playing.moves;
		this.frame = frame;
		const first = Math.floor(frame);
		const next = Math.min(first + 1, motion.frames - 1);
		const part = frame - first;

		const [p, q] = [new THREE.Vector3(), new THREE.Vector3()];
		const [r, s] = [new THREE.Quaternion(), new THREE.Quaternion()];
		const one = new THREE.Vector3(1, 1, 1);
		const bones = motion.bones.length;
		motion.bones.forEach((bone, i) => {
			const [from, to] = [(first * bones + i) * 7, (next * bones + i) * 7];
			p.fromArray(motion.moves, from).lerp(q.fromArray(motion.moves, to), part);
			r.fromArray(motion.moves, from + 3).slerp(s.fromArray(motion.moves, to + 3), part);
			// About the bone's own place: so far from the origin a fast blink drifts between two frames.
			q.fromArray(motion.places[i]);
			p.add(q).sub(q.applyQuaternion(r));
			playing.moves.get(bone.toLowerCase())!.compose(p, r, one);
		});

		const { offsets } = playing;
		offsets.fill(0);
		const shapes = motion.shapes.length;
		motion.shapes.forEach(({ vertices, offsets: by }, i) => {
			const on = THREE.MathUtils.lerp(motion.weights[first * shapes + i], motion.weights[next * shapes + i], part);
			if (!on) return;
			for (let v = 0; v < vertices.length; v++) for (let k = 0; k < 3; k++) offsets[vertices[v] * 3 + k] += by[v * 3 + k] * on;
		});
		for (const { skin } of playing.surfaces) skin?.place(offsets, playing.moves);
		for (const { mesh, rest, skin, normals, by } of playing.surfaces) {
			const to = mesh.position.array as Float32Array;
			if (by) moveFollowed(by, rest, offsets, to);
			else for (let i = 0; i < to.length; i++) to[i] = rest[i] + offsets[i];
			mesh.position.needsUpdate = true;
			if (!skin || !normals || !mesh.normal) continue;
			normals.turn(skin.moved, mesh.normal.array as Float32Array);
			skin.unturn(mesh.normal.array as Float32Array);
			mesh.normal.needsUpdate = true;
		}
		return playing.moves;
	}

	private still() {
		if (this.frame >= 0)
			for (const { mesh, rest, normals } of this.playing?.surfaces ?? []) {
				(mesh.position.array as Float32Array).set(rest);
				mesh.position.needsUpdate = true;
				if (!normals || !mesh.normal) continue;
				(mesh.normal.array as Float32Array).set(normals.rest);
				mesh.normal.needsUpdate = true;
			}
		this.frame = -1;
	}

	/** `null` for a figure without that head. */
	private prepare(motion: FaceMotion): Expression['playing'] {
		const head = this.meshes.find((m) => m.geometry === motion.geometry);
		if (!head) return null;
		const rest = (head.position.array as Float32Array).slice();
		// How far each of the head's vertices gets at most.
		const reach = new Float32Array(head.position.count);
		motion.shapes.forEach(({ vertices, offsets }, i) => {
			let on = 0;
			for (let f = i; f < motion.weights.length; f += motion.shapes.length) on = Math.max(on, Math.abs(motion.weights[f]));
			vertices.forEach((v, k) => (reach[v] += on * Math.hypot(offsets[k * 3], offsets[k * 3 + 1], offsets[k * 3 + 2])));
		});
		const field = new FaceField(rest);
		const surfaces: Surface[] = [
			{ mesh: head, rest, skin: new HeadSkin(motion, rest), normals: head.normal ? new TurningNormals(rest, (head.normal.array as Float32Array).slice(), head.indices) : undefined }
		];
		for (const mesh of this.meshes) {
			if (mesh === head) continue;
			const own = (mesh.position.array as Float32Array).slice();
			const by = field.followedBy(own, reach, STILL);
			if (by) surfaces.push({ mesh, rest: own, by });
		}
		return { motion, surfaces, offsets: new Float32Array(rest.length), moves: new Map(motion.bones.map((b) => [b.toLowerCase(), new THREE.Matrix4()])) };
	}
}

/**
 * Where the head's bones bring its surface (`FaceSkin`), and what to hand the
 * GPU so that it gets there: with only four bones a vertex it would miss, and
 * it turns the normals with the bones, which is wrong where they slide apart.
 */
class HeadSkin {
	/** The surface as the bones leave it. */
	readonly moved: Float32Array;
	/** Per vertex, column by column: from a direction there back to before the GPU's bones. */
	private readonly back: Float32Array;

	constructor(
		private readonly motion: FaceMotion,
		private readonly rest: Float32Array
	) {
		this.moved = rest.slice();
		this.back = new Float32Array(rest.length * 3);
	}

	/** Change `offsets` of the surface at rest into those to hand the GPU. */
	place(offsets: Float32Array, moves: Map<string, THREE.Matrix4>) {
		const { moved, back, rest } = this;
		const { bones, skin } = this.motion;
		const of = bones.map((b) => moves.get(b.toLowerCase())!.elements);
		const [whole, kept] = [new THREE.Matrix4(), new THREE.Matrix4()];
		const at = new THREE.Vector3();
		for (let v = 0, i = 0; v * 3 < rest.length; v++) {
			// The bones that stay where they are have the rest of the weight.
			whole.identity();
			kept.identity();
			for (; skin.vertices[i] === v; i++) {
				const m = of[skin.bones[i]];
				for (let k = 0; k < 16; k++) {
					const by = m[k] - (k % 5 ? 0 : 1);
					whole.elements[k] += by * skin.whole[i];
					kept.elements[k] += by * skin.kept[i];
				}
			}
			const o = v * 3;
			at.set(rest[o] + offsets[o], rest[o + 1] + offsets[o + 1], rest[o + 2] + offsets[o + 2]);
			at.applyMatrix4(whole).toArray(moved, o);
			at.applyMatrix4(kept.invert());
			offsets[o] = at.x - rest[o];
			offsets[o + 1] = at.y - rest[o + 1];
			offsets[o + 2] = at.z - rest[o + 2];
			for (let k = 0; k < 9; k++) back[v * 9 + k] = kept.elements[k + Math.floor(k / 3)];
		}
	}

	/** Turn the normals of `moved` into those to hand the GPU. */
	unturn(normals: Float32Array) {
		const { back } = this;
		for (let o = 0; o < normals.length; o += 3) {
			const [x, y, z] = [normals[o], normals[o + 1], normals[o + 2]];
			for (let k = 0; k < 3; k++) normals[o + k] = back[o * 3 + k] * x + back[o * 3 + 3 + k] * y + back[o * 3 + 6 + k] * z;
		}
	}
}
