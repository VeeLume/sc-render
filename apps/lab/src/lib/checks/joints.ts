// Where a pose bends a figure further than any of the game's animations does.
import * as THREE from 'three';
import type { PosedBone } from '@veelume/sc-render';
import { JOINTS, NEAR } from './joint-fit';

const DEG = Math.PI / 180;
/** Degrees past them that are no reason to say so: of 221 animations 2 go further, and look it. */
const SLACK = 15;

/** What each joint is called, and the bone its own bone reaches to. */
const NAMES: Record<string, [string, string]> = {
	spine: ['lower back', 'spine1'],
	spine1: ['back', 'spine2'],
	spine2: ['back', 'spine3'],
	spine3: ['upper back', 'neck'],
	neck: ['neck', 'head'],
	head: ['head', ''],
	leftshoulder: ['left collarbone', 'leftarm'],
	leftarm: ['left shoulder', 'leftforearm'],
	leftforearm: ['left elbow', 'lefthand'],
	lefthand: ['left wrist', 'lefthandmiddle1'],
	leftupleg: ['left hip', 'leftleg'],
	leftleg: ['left knee', 'leftfoot'],
	leftfoot: ['left ankle', 'lefttoe']
};

const known = new Map<string, THREE.Quaternion[]>();

/** What the animations do with a joint. */
function rotations(skeleton: string, joint: string): THREE.Quaternion[] {
	const key = `${skeleton}/${joint}`;
	let all = known.get(key);
	if (!all) {
		const numbers = JOINTS[skeleton]?.[joint] ?? [];
		all = [];
		for (let i = 0; i < numbers.length; i += 3) {
			const [x, y, z] = numbers.slice(i, i + 3).map((n) => n / 1000);
			all.push(new THREE.Quaternion(x, y, z, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z))).normalize());
		}
		known.set(key, all);
	}
	return all;
}

const place = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m);
const rotation = (m: THREE.Matrix4) => new THREE.Quaternion().setFromRotationMatrix(m);

/** One line for every joint that is past them, the furthest first; `skeleton` is the figure's `.chr`. */
export function overbent(bones: Map<string, PosedBone>, skeleton: string): string[] {
	const file = skeleton.toLowerCase().replace(/^.*[\\/]|\.chr$/g, '');
	const found: { past: number; line: string }[] = [];
	for (const [left, [leftName, leftTo]] of Object.entries(NAMES)) {
		const all = rotations(file, left);
		if (!all.length) continue;
		for (const mirrored of left.startsWith('left') ? [false, true] : [false]) {
			const side = (s: string) => (mirrored ? s.replace('left', 'right') : s);
			const bone = bones.get(side(left));
			const parent = bone?.parent ? bones.get(bone.parent) : undefined;
			if (!bone?.bind || !parent?.bind) continue;
			// From the bind pose, along the model's axes, and that under the parent.
			const turned = (b: PosedBone) => rotation(b.at).multiply(rotation(b.bind!).invert());
			const q = turned(parent).invert().multiply(turned(bone));
			const seen = mirrored ? new THREE.Quaternion(q.x, -q.y, -q.z, q.w) : q;
			const past = Math.min(...all.map((a) => a.angleTo(seen))) / DEG - NEAR;
			if (past < SLACK) continue;
			const to = bones.get(side(leftTo))?.bind;
			const along = to ? place(to).sub(place(bone.bind)).normalize() : new THREE.Vector3(0, 0, 1);
			const about = q.x * along.x + q.y * along.y + q.z * along.z;
			const twist = THREE.MathUtils.euclideanModulo((2 * Math.atan2(about, q.w)) / DEG + 180, 360) - 180;
			const bend = (2 * Math.acos(Math.min(1, Math.hypot(q.w, about)))) / DEG;
			const line = `${side(leftName)}: ${past.toFixed(0)} degrees past what the game's animations do (from the bind pose twisted ${Math.abs(twist).toFixed(0)}, bent ${bend.toFixed(0)})`;
			found.push({ past, line });
		}
	}
	return found.sort((a, b) => b.past - a.past).map((f) => f.line);
}
