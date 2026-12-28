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
	/** How far the fingers are closed: 0 straight, 1 a fist; one for all or thumb, index, middle, ring, little. */
	grip?: number | [number, number, number, number, number];
}

/**
 * An expression, made by hand from the head's bones: the game's own face
 * animations drive its expression rig, which nothing here reads. 1 is much,
 * 0 nothing.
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

const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
/** How far each joint of a closed finger bends, from the hand outwards. */
const FIST = [80, 95, 60];
const THUMB = [20, 35, 45];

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

/** What `Cell.adjust` takes, for `pose`; a bone it names and the figure lacks is an error. */
export function poseEdit(pose: Pose, face: Rest = new Map()): PoseEdit {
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
				way.normalize();
				// The elbow goes to the hinted side of the line to the hand.
				const hint = r.elbow ? v(r.elbow) : at(elbow).sub(root);
				const side = hint.projectOnPlane(way).normalize();
				const along = (upper * upper - lower * lower + far * far) / (2 * far);
				const bend = root.clone().addScaledVector(way, along).addScaledVector(side, Math.sqrt(Math.max(0, upper * upper - along * along)));
				turn(shoulder, between(at(elbow).sub(root), bend.sub(root)));
				turn(elbow, between(at(hand).sub(at(elbow)), root.clone().addScaledVector(way, far).sub(at(elbow))));
			}
			/** The hand's own axes now: along the fingers, and out of the palm. */
			const axes = () => {
				const along = at(joint('middle', 1)).sub(at(hand)).normalize();
				const across = at(joint('index', 1)).sub(at(joint('pinky', 1)));
				const palm = (side === 'right' ? along.clone().cross(across) : across.clone().cross(along)).normalize();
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
				const grip = typeof r.grip === 'number' ? FINGERS.map(() => r.grip as number) : r.grip;
				FINGERS.forEach((finger, f) => {
					for (let i = 1; i <= 3; i++) {
						if (!bones.has(joint(finger, i))) continue;
						const { along, palm } = axes();
						const hinge = along.cross(palm).normalize();
						turn(joint(finger, i), new THREE.Quaternion().setFromAxisAngle(hinge, (finger === 'thumb' ? THUMB : FIST)[i - 1] * grip[f] * DEG));
					}
				});
			}
		};
		if (pose.left) reach('left', pose.left);
		if (pose.right) reach('right', pose.right);
	};
	return { body, added };
}
