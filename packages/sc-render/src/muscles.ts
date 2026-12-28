// The bones between the joints: they carry the skin over a hip, an armpit or a
// wrist. The game's files have no rule for them, its clips just bring them
// along, so a pose changed by hand would leave them where the clip had them.
// Here they go along with the change the way they do in the clips
// (`muscle-fit.ts`): `…_def` are muscles, `…_Start_sIk1` twist a limb, at the
// wrist and the ankle with the hand and the foot, at the shoulder and the hip
// against the arm and the leg, so that the skin there does not wring.
import * as THREE from 'three';
import { MUSCLES, type MuscleFit } from './muscle-fit';

type Bones = Map<string, THREE.Matrix4>;

/** Turns (radians) and ways (metres) smaller than this are none: rounding. */
const NONE = 1e-4;

const place = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m);
const rotation = (m: THREE.Matrix4) => new THREE.Quaternion().setFromRotationMatrix(m).normalize();
const mirrored = (name: string) => name.replace(/^(left|right)/, (side) => (side === 'left' ? 'right' : 'left'));

/** The angle between two turns; `angleTo` takes rounding for a tenth of a degree. */
const apart = (a: THREE.Quaternion, b: THREE.Quaternion) => {
	const { x, y, z } = a.clone().invert().multiply(b);
	return 2 * Math.hypot(x, y, z);
};

/** How far `q` turns about `axis`, in radians. */
const twist = (q: THREE.Quaternion, axis: THREE.Vector3) => 2 * Math.atan2(q.x * axis.x + q.y * axis.y + q.z * axis.z, q.w);

function turnBy(v: THREE.Vector3): THREE.Quaternion {
	const angle = v.length();
	return angle ? new THREE.Quaternion().setFromAxisAngle(v.clone().divideScalar(angle), angle) : new THREE.Quaternion();
}

interface Muscle {
	bone: string;
	by: string[];
	fit: MuscleFit;
	/** Along the limb it twists. */
	axis: THREE.Vector3 | null;
	/** The fit is the other side's. */
	mirror: boolean;
}

export class Muscles {
	private readonly muscles: Muscle[] = [];
	/** What is looked at before and after a change. */
	private readonly watched = new Set<string>();

	/** `file`: the skeleton's; in one that was not fitted nothing follows. */
	constructor(
		file: string,
		private readonly base: Map<string, { bind: THREE.Matrix4; parent: string | null }>
	) {
		const has = (names: string[]) => names.every((n) => base.get(n)?.parent);
		const stem = file.toLowerCase().replace(/^.*[\\/]|\.chr$/g, '');
		for (const [name, fit] of Object.entries(MUSCLES[stem] ?? {})) {
			for (const mirror of name.startsWith('left') ? [false, true] : [false]) {
				const [bone, ...by] = [name, ...fit.by].map((n) => (mirror ? mirrored(n) : n));
				const limb = fit.twist?.along.map((n) => (mirror ? mirrored(n) : n)) ?? [];
				if (!has([bone, ...by, ...limb])) continue;
				const [from, to] = limb.map((n) => place(base.get(n)!.bind));
				this.muscles.push({ bone, by, fit, axis: to ? to.sub(from).normalize() : null, mirror });
				for (const n of [bone, ...by]) this.watched.add(n).add(base.get(n)!.parent!);
			}
		}
	}

	/** What `follow` has to know of a pose before it is changed. */
	before(bones: Bones): Bones {
		return new Map([...this.watched].flatMap((name) => (bones.has(name) ? [[name, bones.get(name)!.clone()]] : [])));
	}

	/**
	 * Let the bones between the joints go along with what has changed since
	 * `before`. One whose joints have not moved, or that was moved itself, stays.
	 */
	follow(bones: Bones, before: Bones) {
		// All of them by the joints alone: none is another's joint.
		for (const muscle of this.muscles) {
			const [was, is] = [before, bones].map((b) => muscle.by.map((joint) => this.turned(b, joint)));
			if (is.every((q, i) => apart(q, was[i]) < NONE) || this.moved(bones, before, muscle.bone)) continue;
			const [from, to] = [was, is].map((turns) => this.fitted(muscle, turns));
			this.change(bones, muscle.bone, turnBy(to.turn).multiply(turnBy(from.turn).invert()), to.move.sub(from.move));
		}
	}

	/** How a bone is turned under its parent from the bind pose, along the model's axes. */
	private turned(bones: Bones, name: string): THREE.Quaternion {
		const { bind, parent } = this.base.get(name)!;
		const up = rotation(bones.get(parent!)!).multiply(rotation(this.base.get(parent!)!.bind).invert());
		return up.invert().multiply(rotation(bones.get(name)!)).multiply(rotation(bind).invert());
	}

	/** Whether the change moved the bone itself, not only what it hangs on. */
	private moved(bones: Bones, before: Bones, name: string): boolean {
		const parent = this.base.get(name)!.parent!;
		const [was, is] = [before, bones].map((b) => b.get(parent)!.clone().invert().multiply(b.get(name)!));
		return place(was).distanceTo(place(is)) > NONE || apart(rotation(was), rotation(is)) > NONE;
	}

	/** Turn a bone in place and then move it, both along the axes its parent had in the bind pose. */
	private change(bones: Bones, name: string, turn: THREE.Quaternion, move: THREE.Vector3) {
		const parent = this.base.get(name)!.parent!;
		const up = rotation(bones.get(parent)!).multiply(rotation(this.base.get(parent)!.bind).invert());
		const m = bones.get(name)!;
		const at = place(m).add(move.applyQuaternion(up));
		const turned = up.clone().multiply(turn).multiply(up.invert()).multiply(rotation(m));
		m.compose(at, turned, new THREE.Vector3(1, 1, 1));
	}

	/** Where the fit has a bone under its parent when its joints are turned like this. */
	private fitted({ fit, axis, mirror }: Muscle, turns: THREE.Quaternion[]) {
		const [move, turn] = [new THREE.Vector3(), new THREE.Vector3()];
		const row = new THREE.Vector3();
		turns.forEach((q, j) => {
			// The table goes row by row, three.js column by column.
			const m = new THREE.Matrix4().makeRotationFromQuaternion(q).elements;
			for (let k = 0; k < 9; k++) {
				const [r, c] = [Math.floor(k / 3), k % 3];
				const x = (mirror && (r === 0) !== (c === 0) ? -1 : 1) * m[c * 4 + r] - (r === c ? 1 : 0);
				const at = (j * 9 + k) * 3;
				if (fit.move) move.addScaledVector(row.fromArray(fit.move, at), x / 1000);
				turn.addScaledVector(row.fromArray(fit.turn, at), x / 1000);
			}
		});
		if (mirror) {
			move.x = -move.x;
			turn.set(turn.x, -turn.y, -turn.z);
		}
		if (axis) turn.addScaledVector(axis, fit.twist!.share * twist(turns[0], axis));
		return { move, turn };
	}
}
