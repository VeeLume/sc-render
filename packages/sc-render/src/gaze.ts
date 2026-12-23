// A character looking at the viewer. The game's look poses (`SceneItem.look`)
// give the turn of neck and head for a grid of directions, laid on whatever
// the animation does, as the engine's directional blends are: each joint by
// how far a pose has it from the middle one. The eyes do the rest.
//
// Directions are in the chest's frame, as angles: yaw to the figure's left,
// pitch up. A figure at rest faces +Y with +Z up.
import * as THREE from 'three';
import type { MotionData } from './library';

/** What a look pose turns, from the chest up. */
export const JOINTS = ['neck', 'neck1', 'head'] as const;
type Joint = (typeof JOINTS)[number];

const DEG = Math.PI / 180;
/** Looking up, level and down. */
const ROWS = 3;
/** How far the figure looks aside or up before it gives up and faces front, and how near it must come to look again. */
const REACH = { yaw: 70 * DEG, pitch: 45 * DEG };
const AGAIN = 0.85;
/** How far the eyes turn in the head. */
const EYES = { yaw: 25 * DEG, pitch: 15 * DEG };
/** How much of the way to the viewer the head goes, a fit to a picture of the character creator; the eyes go the rest. */
const HEAD = 0.6;
/** The head closes in on where it looks in about this many seconds, at no more than `SPEED` a second. */
const EASE = 0.2;
const SPEED = 120 * DEG;
/** Nearer than this it has arrived. */
const THERE = 0.05 * DEG;

export interface Angles {
	yaw: number;
	pitch: number;
}

const { clamp } = THREE.MathUtils;

function anglesOf(d: THREE.Vector3): Angles {
	return { yaw: Math.atan2(-d.x, d.y), pitch: Math.asin(clamp(d.z / d.length(), -1, 1)) };
}

/** Where `value` lies on a run of values that rise or fall: 1.5 is halfway from the second to the third. Clamped. */
function placeOn(run: number[], value: number): number {
	const sign = run[run.length - 1] < run[0] ? -1 : 1;
	for (let i = 1; i < run.length; i++) {
		if (sign * value > sign * run[i] && i < run.length - 1) continue;
		const step = run[i] - run[i - 1];
		return i - 1 + (step ? clamp((value - run[i - 1]) / step, 0, 1) : 0);
	}
	return 0;
}

/** The head's part of a turn, and what the eyes cannot reach. */
export function headShare({ yaw, pitch }: Angles): Angles {
	const share = (by: number, eyes: number) => Math.sign(by) * Math.max(Math.abs(by) * HEAD, Math.abs(by) - eyes);
	return { yaw: share(yaw, EYES.yaw), pitch: share(pitch, EYES.pitch) };
}

/** Where a skeleton's joints rest, in model space. */
export type Rest = (bone: string) => THREE.Quaternion;

/** The look poses of one skeleton. */
export class LookPoses {
	/** The direction of the head per pose, row by row. */
	private readonly aims: Angles[] = [];
	/** Per pose, how each joint turns from the middle pose, in its own frame. */
	private readonly turns: Record<Joint, THREE.Quaternion>[] = [];
	private readonly columns: number;
	/** The head's front, in its own frame. */
	private readonly front: THREE.Vector3;
	private readonly uprightChest: THREE.Quaternion;
	private readonly uprightHead: THREE.Quaternion;

	/** `order`: the skeleton's bones as `poses` has them; `chest`: what the neck stands on. */
	constructor(
		poses: MotionData,
		order: string[],
		rest: Rest,
		readonly chest: string
	) {
		this.columns = Math.floor(poses.frames / ROWS);
		this.uprightChest = rest(chest).invert();
		this.uprightHead = rest('head').invert();
		this.front = new THREE.Vector3(0, 1, 0).applyQuaternion(this.uprightHead);
		const at = (pose: number, bone: string) =>
			new THREE.Quaternion().fromArray(poses.data, (pose * poses.bones + order.indexOf(bone)) * 7 + 3);
		const local = (pose: number, i: number) =>
			at(pose, i ? JOINTS[i - 1] : chest)
				.invert()
				.multiply(at(pose, JOINTS[i]));
		const middle = (this.columns * ROWS - 1) / 2;
		const still = JOINTS.map((_, i) => local(middle, i).invert());
		for (let pose = 0; pose < this.columns * ROWS; pose++) {
			const turn = JOINTS.map((joint, i) => [joint, still[i].clone().multiply(local(pose, i))]);
			this.turns.push(Object.fromEntries(turn) as Record<Joint, THREE.Quaternion>);
			this.aims.push(this.direction(at(pose, chest), at(pose, 'head')));
		}
	}

	/** Whether a file has the poses this can blend. */
	static fits(poses: MotionData, order: string[], chest: string | null): chest is string {
		const columns = poses.frames / ROWS;
		return poses.bones === order.length && columns % 2 === 1 && columns > 1 && [chest, ...JOINTS].every((b) => !!b && order.includes(b));
	}

	/** Where the head faces, seen from the chest. */
	direction(chest: THREE.Quaternion, head: THREE.Quaternion): Angles {
		return this.angles(chest, this.front.clone().applyQuaternion(head));
	}

	/** A direction in model space as the chest has it. */
	angles(chest: THREE.Quaternion, d: THREE.Vector3): Angles {
		return anglesOf(d.clone().applyQuaternion(chest.clone().multiply(this.uprightChest).invert()));
	}

	/** The joints' turns for a direction of the head, between the poses around it; the outermost ones beyond them. */
	private blend({ yaw, pitch }: Angles): Record<Joint, THREE.Quaternion> {
		const { aims, columns } = this;
		const between = (a: number, b: number, t: number) => a + (b - a) * t;
		const row = (v: number, u: number, of: 'yaw' | 'pitch') => {
			const [r, c] = [Math.min(Math.floor(v), ROWS - 2), Math.min(Math.floor(u), columns - 2)];
			const along = (r: number) => between(aims[r * columns + c][of], aims[r * columns + c + 1][of], u - c);
			return between(along(r), along(r + 1), v - r);
		};
		const steps = (n: number) => Array.from({ length: n }, (_, i) => i);
		// The rows reach unequally far aside, so row and column depend on each other.
		let [u, v] = [(columns - 1) / 2, 1];
		for (let i = 0; i < 6; i++) {
			u = placeOn(
				steps(columns).map((c) => row(v, c, 'yaw')),
				yaw
			);
			v = placeOn(
				steps(ROWS).map((r) => row(r, u, 'pitch')),
				pitch
			);
		}
		const [r, c] = [Math.min(Math.floor(v), ROWS - 2), Math.min(Math.floor(u), columns - 2)];
		const mix = (joint: Joint) => {
			const q = (r: number) => this.turns[r * columns + c][joint].clone().slerp(this.turns[r * columns + c + 1][joint], u - c);
			return q(r).slerp(q(r + 1), v - r);
		};
		return { neck: mix('neck'), neck1: mix('neck1'), head: mix('head') };
	}

	/**
	 * Turn the head by `by` from where the animation has it. `at`: where that
	 * has the chest and the joints; the joints' new places come back.
	 */
	turn(at: (bone: string) => THREE.Matrix4, by: Angles): Record<Joint, THREE.Matrix4> {
		const chest = at(this.chest);
		const facing = new THREE.Quaternion().setFromRotationMatrix(chest);
		const local = JOINTS.map((joint, i) =>
			at(i ? JOINTS[i - 1] : this.chest)
				.clone()
				.invert()
				.multiply(at(joint))
		);
		const from = this.direction(facing, new THREE.Quaternion().setFromRotationMatrix(at('head')));
		const ask = { ...by };
		const place = () => {
			const turns = this.blend(ask);
			let on = chest;
			const placed = JOINTS.map((joint, i) => {
				on = on.clone().multiply(local[i]).multiply(new THREE.Matrix4().makeRotationFromQuaternion(turns[joint]));
				return [joint, on];
			});
			return Object.fromEntries(placed) as Record<Joint, THREE.Matrix4>;
		};
		let placed = place();
		// The poses start from the middle one; the head may be elsewhere.
		for (let i = 0; i < 2; i++) {
			const now = this.direction(facing, new THREE.Quaternion().setFromRotationMatrix(placed.head));
			ask.yaw += from.yaw + by.yaw - now.yaw;
			ask.pitch += from.pitch + by.pitch - now.pitch;
			placed = place();
		}
		return placed;
	}

	/** The turn, about its own middle, of an eye at `eye` that looks at `target`; `much` from 0, straight ahead, to 1. */
	eye(head: THREE.Matrix4, eye: THREE.Vector3, target: THREE.Vector3, much: number): THREE.Matrix4 {
		const frame = new THREE.Quaternion().setFromRotationMatrix(head).multiply(this.uprightHead);
		const { yaw, pitch } = anglesOf(target.clone().sub(eye).applyQuaternion(frame.clone().invert()));
		const turn = new THREE.Quaternion().setFromEuler(
			new THREE.Euler(clamp(pitch, -EYES.pitch, EYES.pitch) * much, 0, clamp(yaw, -EYES.yaw, EYES.yaw) * much, 'ZXY')
		);
		turn.premultiply(frame).multiply(frame.invert());
		return new THREE.Matrix4()
			.makeTranslation(eye)
			.multiply(new THREE.Matrix4().makeRotationFromQuaternion(turn))
			.multiply(new THREE.Matrix4().makeTranslation(eye.clone().negate()));
	}
}

/** How a figure follows the viewer: how far its head has turned so far, and whether the eyes are on them. */
export class Gaze {
	readonly head: Angles = { yaw: 0, pitch: 0 };
	/** 0: straight ahead, 1: on the viewer. */
	eyes = 0;
	private following = false;

	/**
	 * Go on for `seconds` towards a turn of `wanted`, which is out of reach if
	 * `target`, the direction itself, is; `null` faces front again. `Infinity`
	 * arrives at once. Returns whether it has arrived.
	 */
	follow(wanted: Angles | null, target: Angles | null, seconds: number): boolean {
		const reach = this.following ? 1 : AGAIN;
		this.following =
			!!wanted && !!target && Math.abs(target.yaw) < REACH.yaw * reach && Math.abs(target.pitch) < REACH.pitch * reach;
		const to = this.following ? wanted! : { yaw: 0, pitch: 0 };
		const eyes = this.following ? 1 : 0;
		const part = 1 - Math.exp(-seconds / EASE);
		const [dy, dp] = [to.yaw - this.head.yaw, to.pitch - this.head.pitch];
		const far = Math.hypot(dy, dp);
		const share = far * part > SPEED * seconds ? (SPEED * seconds) / far : part;
		this.head.yaw += dy * share;
		this.head.pitch += dp * share;
		this.eyes += (eyes - this.eyes) * part;
		if (far * (1 - share) > THERE || Math.abs(eyes - this.eyes) > 0.01) return false;
		Object.assign(this.head, to);
		this.eyes = eyes;
		return true;
	}
}
