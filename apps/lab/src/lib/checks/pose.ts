// Poses of one's own, for a case's `pose`: what a figure's motion or stand has
// it do, changed in the figure's own space. Metres and degrees, +Z up, the
// figure faces +Y and its right is +X.
import * as THREE from 'three';
import type { PoseEdit } from '@veelume/sc-render';

type Vec3 = [number, number, number];
type Side = 'left' | 'right';

/** Where a hand goes. What is left out stays as the motion has it. */
export interface Reach {
	/** The wrist's place: in the figure's space, or away from `from` (a bone) along the figure's axes. */
	to?: Vec3;
	from?: string;
	/** Where the elbow points. */
	elbow?: Vec3;
	/** Where the straight fingers point, and where the palm faces. */
	fingers?: Vec3;
	palm?: Vec3;
	/** How far the fingers are closed, whatever the motion has them do: 0 a flat hand, 1 a fist; one for all or thumb, index, middle, ring, little. */
	grip?: number | [number, number, number, number, number];
}

/**
 * An expression, made by hand from the head's bones, for what none of the
 * game's own face animations (`Case.face`) does. 1 is much, 0 nothing.
 */
export interface Face {
	/** How far the mouth is open. */
	jaw?: number;
	/** Eyes wide open; -1 shut. */
	eyes?: number;
	/** Brows up; below 0 drawn down. */
	brows?: number;
	/** Inner ends of the brows up, outer ends down. */
	worry?: number;
	/** Corners of the mouth up and out; below 0 down. */
	smile?: number;
}

export interface Pose {
	face?: Face;
	/** Bones turned with all that hangs on them, in this order: degrees about the figure's X (nods back), Y (tilts to its right) and Z (turns to its left). */
	turn?: Record<string, Vec3>;
	left?: Reach;
	right?: Reach;
}

const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const;
/** How far each part of a finger is bent from the flat hand to the palm side in a fist, from the hand outwards: as far as in the tightest of the game's animations. */
const FIST = [85, 172, 240];
/** Where each part of the thumb points in a flat hand and in a fist, there too: along the fingers, out of the palm, to the index finger's side. */
const THUMB: [Vec3, Vec3][] = [
	[[0.68, 0.32, 0.66], [0.56, 0.68, 0.48]],
	[[0.82, 0.38, 0.43], [0.69, 0.7, -0.16]],
	[[0.88, 0.39, 0.27], [0.54, 0.23, -0.81]]
];

/** Degrees the jaw opens at most. */
const OPEN = 20;

const DEG = Math.PI / 180;
const v = (a: Vec3) => new THREE.Vector3(...a);

/** Where the bones of a face are at rest, by lower-case name. */
export type Rest = Map<string, THREE.Vector3>;

/** How the face's bones move for an expression. */
function expression(f: Face, rest: Rest): Map<string, THREE.Matrix4> {
	const moves = new Map<string, THREE.Matrix4>();
	const { jaw = 0, eyes = 0, brows = 0, worry = 0, smile = 0 } = f;
	const move = (bone: string, by: THREE.Matrix4) => {
		const name = `facial_${bone}`.toLowerCase();
		if (!rest.has(name)) return;
		moves.set(name, by.multiply(moves.get(name) ?? new THREE.Matrix4()));
	};
	/** Degrees about the figure's X through a bone's place, forward parts going up. */
	const lift = (bone: string, degrees: number, about = bone) => {
		const at = rest.get(`facial_${about}`.toLowerCase());
		if (!at) return;
		const turn = new THREE.Matrix4().makeRotationX(degrees * DEG);
		move(bone, new THREE.Matrix4().makeTranslation(at).multiply(turn).multiply(new THREE.Matrix4().makeTranslation(at.clone().negate())));
	};
	/** Millimetres. */
	const shift = (bone: string, x: number, y: number, z: number) => move(bone, new THREE.Matrix4().makeTranslation(x / 1000, y / 1000, z / 1000));

	// The lips do not hang on the jaw: each goes its share of the way.
	const open = (bone: string, share: number) => lift(bone, -OPEN * jaw * share, 'LOD1_C_Jaw');
	open('LOD1_C_Jaw', 1);
	for (const [bone, share] of [['LOD1_C_LipLower', 1], ['LOD1_C_UnderChin', 0.6]] as const) open(bone, share);
	for (const [side, out] of [['L', -1], ['R', 1]] as const) {
		const both = (bone: string) => `LOD1_${side}_${bone}`;
		open(both('LipLower'), 0.95);
		open(both('LipLowerOuter'), 0.8);
		open(both('LipCorner'), 0.45);
		open(both('UnderChin'), 0.5);
		open(both('CheekLower'), 0.4);
		open(both('NasolabialBulge'), 0.35);
		open(both('Masseter'), 0.15);
		open(`LOD0_${side}_JawBulge`, 0.4);
		open(`LOD0_${side}_LipCornerSkinUpper`, 0.3);

		lift(both('EyelidUpper'), eyes > 0 ? 11 * eyes : 34 * eyes);
		lift(both('EyelidLower'), eyes > 0 ? -7 * eyes : -8 * eyes);

		const up = 7 * brows;
		shift(both('ForeheadIn'), 0, 0, up + 6 * worry);
		shift(both('ForeheadMid'), 0, 0, up + 1 * worry);
		shift(both('ForeheadOut'), 0, 0, up - 4 * worry);
		shift(both('EyesackUpper'), 0, 0, 0.5 * up);
		shift(both('EyelidUpperFurrow'), 0, 0, 0.3 * up);

		shift(both('LipCorner'), out * 5 * Math.max(0, smile), -2 * Math.abs(smile), 6 * smile);
		for (const lip of ['LipUpperOuter', 'LipLowerOuter']) shift(both(lip), out * 2 * Math.max(0, smile), 0, 2.5 * smile);
		shift(both('CheekInner'), 0, 0, 3 * Math.max(0, smile));
		shift(both('CheekOuter'), 0, 0, 3 * Math.max(0, smile));
	}
	shift('LOD1_C_Forehead', 0, 0, 5 * brows + 2 * worry);
	return moves;
}

/** What `Cell.adjust` takes, for `pose`; a bone it names and the figure lacks is an error. What it cannot do goes to `notes`. */
export function poseEdit(pose: Pose, face: Rest = new Map(), notes = new Set<string>()): PoseEdit {
	const added = pose.face && expression(pose.face, face);
	const body: PoseEdit['body'] = (bones, parents) => {
		const children = new Map<string, string[]>();
		for (const [bone, parent] of parents) if (parent) children.set(parent, [...(children.get(parent) ?? []), bone]);
		const matrix = (bone: string) => {
			const m = bones.get(bone.toLowerCase());
			if (!m) throw new Error(`pose: no bone ${bone}`);
			return m;
		};
		const at = (bone: string) => new THREE.Vector3().setFromMatrixPosition(matrix(bone));
		const turn = (bone: string, q: THREE.Quaternion) => {
			const pivot = at(bone);
			const by = new THREE.Matrix4()
				.makeTranslation(pivot)
				.multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
				.multiply(new THREE.Matrix4().makeTranslation(pivot.negate()));
			const left = [bone.toLowerCase()];
			for (let b; (b = left.pop()); left.push(...(children.get(b) ?? []))) matrix(b).premultiply(by);
		};
		const between = (a: THREE.Vector3, b: THREE.Vector3) => new THREE.Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());

		for (const [bone, by] of Object.entries(pose.turn ?? {})) {
			const [x, y, z] = by.map((d) => d * DEG);
			turn(bone, new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'ZXY')));
		}

		const reach = (side: Side, r: Reach) => {
			const [shoulder, elbow, hand] = [`${side}arm`, `${side}forearm`, `${side}hand`];
			const joint = (finger: string, i: number) => `${side}hand${finger}${i}`;
			if (r.to) {
				const target = v(r.to).add(r.from ? at(r.from) : new THREE.Vector3());
				const root = at(shoulder);
				const [upper, lower] = [root.distanceTo(at(elbow)), at(elbow).distanceTo(at(hand))];
				const way = target.clone().sub(root);
				const far = THREE.MathUtils.clamp(way.length(), Math.abs(upper - lower) + 0.01, upper + lower - 0.002);
				const off = Math.abs(way.length() - far);
				if (off > 0.005) notes.add(`${side} hand: ${(off * 100).toFixed(1)} cm short of its "to", the arm is ${way.length() > far ? 'not that long' : 'not that short'}`);
				way.normalize();
				// The elbow goes to the hinted side of the line to the hand.
				const hint = r.elbow ? v(r.elbow) : at(elbow).sub(root);
				const out = hint.projectOnPlane(way).normalize();
				const along = (upper * upper - lower * lower + far * far) / (2 * far);
				const bend = root.clone().addScaledVector(way, along).addScaledVector(out, Math.sqrt(Math.max(0, upper * upper - along * along)));
				/** What the elbow bends about; nothing to go by in a straight arm. */
				const hinge = (end: THREE.Vector3) => at(elbow).sub(root).normalize().cross(end.clone().sub(at(elbow)).normalize());
				turn(shoulder, between(at(elbow).sub(root), bend.sub(root)));
				const end = root.clone().addScaledVector(way, far);
				// The upper arm rolls until the elbow, which bends one way only, bends towards the hand's place.
				const [is, wanted] = [hinge(at(hand)), hinge(end)];
				if (is.length() > 0.05 && wanted.length() > 0.05) {
					const along = at(elbow).sub(root).normalize();
					turn(shoulder, new THREE.Quaternion().setFromAxisAngle(along, Math.atan2(along.dot(is.clone().cross(wanted)), is.dot(wanted))));
				}
				turn(elbow, between(at(hand).sub(at(elbow)), end.sub(at(elbow))));
			}
			/** The hand's own axes now: along the fingers, and out of the palm. */
			const axes = () => {
				const along = at(joint('middle', 1)).sub(at(hand)).normalize();
				const across = at(joint('index', 1)).sub(at(joint('pinky', 1)));
				const palm = (side === 'right' ? across.clone().cross(along) : along.clone().cross(across)).normalize();
				return { along, palm };
			};
			if (r.fingers) turn(hand, between(axes().along, v(r.fingers)));
			if (r.palm) {
				const { along, palm } = axes();
				const wanted = v(r.palm).projectOnPlane(along).normalize();
				const by = Math.atan2(along.dot(palm.clone().cross(wanted)), palm.dot(wanted));
				turn(hand, new THREE.Quaternion().setFromAxisAngle(along, by));
			}
			if (r.grip !== undefined) {
				const [thumb, ...fingers] = typeof r.grip === 'number' ? [r.grip, r.grip, r.grip, r.grip, r.grip] : r.grip;
				const { along, palm } = axes();
				const hinge = along.clone().cross(palm);
				/** Where the part of a finger behind a joint points; the last one ends in no bone, but lies in its own as the one before does. */
				const part = (finger: string, i: number) => {
					const from = joint(finger, Math.min(i, 2));
					const way = at(joint(finger, Math.min(i, 2) + 1)).sub(at(from)).normalize();
					return i < 3 ? way : way.transformDirection(matrix(from).clone().invert()).transformDirection(matrix(joint(finger, 3)));
				};
				const has = (finger: string) => [1, 2, 3].every((i) => bones.has(joint(finger, i)));
				FINGERS.forEach((finger, f) => {
					if (!has(finger)) return;
					FIST.forEach((bent, i) => {
						const way = part(finger, i + 1);
						const is = Math.atan2(way.dot(palm), way.dot(along));
						turn(joint(finger, i + 1), new THREE.Quaternion().setFromAxisAngle(hinge, bent * fingers[f] * DEG - is));
					});
				});
				if (has('thumb')) {
					const side = hinge.clone().multiplyScalar(Math.sign(hinge.dot(at(joint('index', 1)).sub(at(joint('pinky', 1))))));
					THUMB.forEach(([open, closed], i) => {
						const [a, p, s] = v(open).lerp(v(closed), thumb);
						const wanted = along.clone().multiplyScalar(a).addScaledVector(palm, p).addScaledVector(side, s);
						turn(joint('thumb', i + 1), between(part('thumb', i + 1), wanted));
					});
				}
			}
		};
		if (pose.left) reach('left', pose.left);
		if (pose.right) reach('right', pose.right);
	};
	return { body, added };
}
