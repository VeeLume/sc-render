// A character's bones: where a pose, a motion and the turn of the head put them.
import * as THREE from 'three';
import { Expression } from './face-motion';
import { type Angles, Gaze, JOINTS, LookPoses, headShare } from './gaze';
import { Library, type MotionChain, type MotionData } from './library';
import { Muscles } from './muscles';
import type { BoneInfo, FaceMotion, ScenePart } from './types';

const DEG = Math.PI / 180;

/** A caller's own changes to a figure's pose. */
export interface PoseEdit {
	/**
	 * Changes a pose in place: `bones` has every bone of the skeleton by
	 * lower-case name (model space, metres, +Z up, facing +Y), `parents` what
	 * each hangs from. The bones between the joints, which carry the skin,
	 * follow by themselves unless it moves them (`muscles.ts`).
	 */
	body?(bones: Map<string, THREE.Matrix4>, parents: Map<string, string | null>): void;
	/**
	 * Moves of bones that worn skins add, a face's above all, by lower-case
	 * name: in model space as if the figure stood in its bind pose. What hangs
	 * on the bone goes along.
	 */
	added?: Map<string, THREE.Matrix4>;
}

/** A bone of a posed figure, in its space. */
export interface PosedBone {
	at: THREE.Matrix4;
	/** Before posing; none for a bone that a worn skin adds. */
	bind?: THREE.Matrix4;
	parent: string | null;
}

const IDENTITY_SCALE = new THREE.Vector3(1, 1, 1);

export const boneMatrix = (b: BoneInfo) =>
	new THREE.Matrix4().compose(new THREE.Vector3(...b.position), new THREE.Quaternion(...b.rotation), IDENTITY_SCALE);

/**
 * A character's skeleton: the actor's `.chr` plus the bones worn skins add
 * (a skin may carry joints the base lacks, which the engine merges in: the
 * Novikov undersuit's skin brings `magazine_attach_1_override` and friends
 * that its armor core's ports name). Each bone has its bind matrix and, when
 * posing, a posed one (model space); an added bone follows its parent.
 * Skins load on first need.
 */
export class CharacterRig {
	private readonly skins: string[] = [];
	/** Base skeleton by lower-case name: bind matrix and parent name. */
	private readonly base = new Map<string, { bind: THREE.Matrix4; parent: string | null }>();
	private readonly posedBase = new Map<string, THREE.Matrix4>();
	private readonly posedExtra = new Map<string, Promise<THREE.Matrix4 | null>>();
	/** The base bone an added one hangs from, over any others between them. */
	private readonly carrier = new Map<string, string>();
	/** What an added bone hangs from directly. */
	private readonly hangsOn = new Map<string, string>();
	/** The base bones in the skeleton's order, as a motion has them. */
	private order: string[] = [];
	/** What moves with a base bone: `to` is that bone times `offset`. */
	private followers: { name: string; bone: string; offset: THREE.Matrix4 | null; to: THREE.Matrix4; eye: boolean }[] = [];
	/** How it turns its head; `null` when it cannot. */
	private looks: LookPoses | null = null;
	/** The neck or head joint each bone hangs from, itself included. */
	private readonly onNeck = new Map<string, (typeof JOINTS)[number]>();
	/** Where the head faces over a whole motion (`null`: the still pose). */
	private readonly facing = new Map<MotionData | null, Angles>();
	/** Lets the bones between the joints follow `edit`. */
	private muscles: Muscles | null = null;
	/** The caller's own changes to every pose, before the head turns to a viewer. */
	edit: PoseEdit | null = null;
	/** The meshes of its face, for a face animation. */
	readonly expression = new Expression();
	/** The base bones as last moved, where that is not the still pose; a motion without `edit` moves only what something follows. */
	private moved = new Map<string, THREE.Matrix4>();
	/** Skinned meshes bind to the posed skeleton (character renders only). */
	posing = false;
	/** What the pose did, for the render log. */
	notes: string[] = [];

	constructor(
		private readonly lib: Library,
		private readonly root: ScenePart
	) {
		const walk = (p: ScenePart) => {
			for (const piece of p.pieces) if (piece.geometry.toLowerCase().endsWith('.skin')) this.skins.push(piece.geometry);
			for (const a of p.attachments) walk(a.part);
		};
		walk(root);
	}

	/** Every bone as the last `move` left it. */
	bones(): Map<string, PosedBone> {
		const all = new Map<string, PosedBone>();
		if (!this.posing) return all;
		for (const f of this.followers) if (f.offset) all.set(f.name, { at: f.to, parent: this.hangsOn.get(f.name) ?? f.bone });
		for (const [name, { bind, parent }] of this.base) all.set(name, { at: this.moved.get(name) ?? this.posedBase.get(name)!, bind, parent });
		return all;
	}

	/** Load the base skeleton and, with `pose`, stand it up: as in `clip`, else by hand. */
	async init(pose: boolean, clip: string | null = null) {
		const chr = this.root.skeleton;
		if (!pose || !chr?.toLowerCase().endsWith('.chr')) return;
		const bones = await this.lib.skeleton(chr);
		if (!bones.length) return;
		this.order = bones.map((b) => b.name.toLowerCase());
		for (const b of bones) {
			const parent = b.parent != null ? bones[b.parent]?.name.toLowerCase() ?? null : null;
			this.base.set(b.name.toLowerCase(), { bind: boneMatrix(b), parent });
			this.posedBase.set(b.name.toLowerCase(), boneMatrix(b));
		}
		const stand = clip
			? await this.lib.source.pose?.(chr, clip).catch((e: unknown) => {
					this.notes.push(`${clip}: ${e}`);
					return undefined;
				})
			: undefined;
		if (stand?.length) {
			for (const b of stand) this.posedBase.set(b.name.toLowerCase(), boneMatrix(b));
			this.notes.push(clip!);
		} else this.notes.push(...standingPose(this.base, this.posedBase));
		this.posing = true;
	}

	/** Let it turn its head by the poses of `SceneItem.look`. */
	async look(path: string) {
		const chr = this.root.skeleton;
		const chest = this.base.get(JOINTS[0])?.parent ?? null;
		const poses = this.posing && chr ? await this.lib.lookPoses(chr, path) : null;
		if (!poses || !LookPoses.fits(poses, this.order, chest)) return;
		for (const name of this.order) {
			for (let at: string | null = name; at; at = this.base.get(at)?.parent ?? null) {
				const joint = JOINTS.find((j) => j === at);
				if (!joint) continue;
				this.onNeck.set(name, joint);
				break;
			}
		}
		const rest = (bone: string) => new THREE.Quaternion().setFromRotationMatrix(this.base.get(bone)!.bind);
		this.looks = new LookPoses(poses, this.order, rest, chest);
	}

	/** A clip on this skeleton; `null` when nothing here can move. */
	async motion(clip: string, over: string | null = null): Promise<MotionData | null> {
		const chr = this.root.skeleton;
		return this.posing && chr ? this.lib.motion(chr, clip, over) : null;
	}

	/** A chain of clips on this skeleton; `null` when nothing here can move. */
	async chain(chain: MotionChain): Promise<MotionData | null> {
		const chr = this.root.skeleton;
		return this.posing && chr ? this.lib.chain(chr, chain) : null;
	}

	skinBones(skin: string): Promise<BoneInfo[]> {
		return this.lib.skeleton(skin);
	}

	/** A bone the base lacks, from the first worn skin that has it. */
	async find(name: string): Promise<BoneInfo | undefined> {
		for (const skin of this.skins) {
			const hit = (await this.skinBones(skin)).find((b) => b.name.toLowerCase() === name);
			if (hit) return hit;
		}
		return undefined;
	}

	/**
	 * Where a bone is before posing: the base skeleton's word, else the first
	 * worn skin's that has it. A skin's own copy may differ (the female heads'
	 * trapezius bones, by 1 cm and a half turn), but its vertices are authored
	 * to meet the others' on the shared skeleton: binding to the skin's copy
	 * tore the neck from the body by up to 2 cm.
	 */
	async rest(name: string): Promise<THREE.Matrix4 | null> {
		const key = name.toLowerCase();
		const base = this.base.get(key);
		if (base) return base.bind.clone();
		const added = await this.find(key);
		return added ? boneMatrix(added) : null;
	}

	/**
	 * Put `to` where the bone `name` is, and keep it there as the character
	 * moves; `false` for an unknown bone.
	 */
	async follow(name: string, to: THREE.Matrix4): Promise<boolean> {
		const key = name.toLowerCase();
		const at = await this.posed(key);
		if (!at) return false;
		to.copy(at);
		const bone = this.posedBase.has(key) ? key : this.carrier.get(key);
		const eye = /^facial_.*_eyeball$/.test(key);
		if (bone) this.followers.push({ name: key, bone, offset: bone === key ? null : this.posedBase.get(bone)!.clone().invert().multiply(at), to, eye });
		return true;
	}

	/**
	 * Move everything that follows a bone to `seconds` into `motion` (which
	 * repeats), or back to the still pose. With `look` the head goes on towards
	 * a viewer there (`viewer`, model space; `null` for straight ahead) for
	 * `step` seconds. `face` is what the face does, at a moment of its own;
	 * without it the face is at rest. Returns whether the head has arrived.
	 */
	move(
		motion: MotionData | null,
		seconds = 0,
		look?: { gaze: Gaze; viewer: THREE.Vector3 | null; step: number },
		face?: { motion: FaceMotion; seconds: number } | null
	): boolean {
		const expression = this.expression.show(face?.motion ?? null, face ? face.seconds * face.motion.fps : 0);
		const moved = (this.moved = new Map<string, THREE.Matrix4>());
		const { looks } = this;
		if (motion && motion.bones === this.order.length) {
			// The last frame is the first again.
			const steps = Math.max(1, motion.frames - 1);
			const at = (((seconds * motion.fps) % steps) + steps) % steps;
			const frame = Math.floor(at);
			const from = frame * motion.bones * 7;
			const to = Math.min(frame + 1, motion.frames - 1) * motion.bones * 7;
			const [p, q] = [new THREE.Vector3(), new THREE.Vector3()];
			const [r, s] = [new THREE.Quaternion(), new THREE.Quaternion()];
			const used = new Set(this.followers.map((f) => f.bone));
			if (looks) for (const bone of [looks.chest, ...JOINTS]) used.add(bone);
			this.order.forEach((bone, i) => {
				if (!used.has(bone) && !this.edit) return;
				p.fromArray(motion.data, from + i * 7).lerp(q.fromArray(motion.data, to + i * 7), at - frame);
				r.fromArray(motion.data, from + i * 7 + 3).slerp(s.fromArray(motion.data, to + i * 7 + 3), at - frame);
				moved.set(bone, new THREE.Matrix4().compose(p, r, IDENTITY_SCALE));
			});
		}
		if (this.edit) {
			for (const [bone, still] of this.posedBase) if (!moved.has(bone)) moved.set(bone, still.clone());
			if (this.edit.body) {
				this.muscles ??= new Muscles(this.root.skeleton!, this.base);
				const before = this.muscles.before(moved);
				this.edit.body(moved, new Map([...this.base].map(([bone, b]) => [bone, b.parent])));
				this.muscles.follow(moved, before);
			}
		}
		const at = (bone: string) => moved.get(bone) ?? this.posedBase.get(bone)!;
		let arrived = true;
		let eyes = 0;
		if (looks && look) {
			let target: Angles | null = null;
			let by: Angles | null = null;
			if (look.viewer) {
				const chest = new THREE.Quaternion().setFromRotationMatrix(at(looks.chest));
				target = looks.angles(chest, look.viewer.clone().sub(new THREE.Vector3().setFromMatrixPosition(at('head'))));
				// From where the motion has the head on the whole, so its nods stay nods.
				const facing = this.facingIn(looks, motion);
				by = headShare({ yaw: target.yaw - facing.yaw, pitch: target.pitch - facing.pitch });
			}
			arrived = look.gaze.follow(by, target, look.step);
			eyes = look.gaze.eyes;
			if (look.gaze.head.yaw || look.gaze.head.pitch) {
				const turned = looks.turn(at, look.gaze.head);
				const by = new Map(JOINTS.map((j) => [j, turned[j].clone().multiply(at(j).clone().invert())]));
				for (const bone of new Set(this.followers.map((f) => f.bone).concat('head'))) {
					const joint = this.onNeck.get(bone);
					// The joints themselves too, once nothing asks for them any more.
					if (joint) moved.set(bone, by.get(joint)!.clone().multiply(at(bone)));
				}
			}
		}
		for (const f of this.followers) {
			f.to.copy(at(f.bone));
			if (f.offset) {
				const by = this.edit?.added && this.movedBy(this.edit.added, f.name);
				const played = expression && this.expressed(expression, f.name);
				if (by || played) {
					const bind = this.base.get(f.bone)!.bind;
					f.to.multiply(bind.clone().invert());
					if (by) f.to.multiply(by);
					if (played) f.to.multiply(played);
					f.to.multiply(bind);
				}
				f.to.multiply(f.offset);
			}
			if (f.eye && eyes && looks && look?.viewer) f.to.premultiply(looks.eye(at('head'), new THREE.Vector3().setFromMatrixPosition(f.to), look.viewer, eyes));
		}
		return arrived;
	}

	/** How a face animation moves an added bone: as it says, else as the nearest one it hangs on. */
	private expressed(moves: Map<string, THREE.Matrix4>, name: string): THREE.Matrix4 | null {
		for (let at: string | undefined = name; at && !this.base.has(at); at = this.hangsOn.get(at)) {
			const move = moves.get(at);
			if (move) return move;
		}
		return null;
	}

	/** What `moves` do to an added bone, those it hangs on included; `null` for nothing. */
	private movedBy(moves: Map<string, THREE.Matrix4>, name: string): THREE.Matrix4 | null {
		let all: THREE.Matrix4 | null = null;
		for (let at: string | undefined = name; at; at = this.hangsOn.get(at)) {
			const own = moves.get(at);
			if (own) all = all ? all.premultiply(own) : own.clone();
		}
		return all;
	}

	/** Where the head faces on average over a motion, or in the still pose. */
	private facingIn(looks: LookPoses, motion: MotionData | null): Angles {
		const known = this.facing.get(motion);
		if (known) return known;
		const sum = { yaw: 0, pitch: 0 };
		const [chest, head] = [looks.chest, 'head'].map((b) => this.order.indexOf(b));
		const moves = motion && motion.bones === this.order.length ? motion : null;
		const frames = moves?.frames ?? 1;
		for (let i = 0; i < frames; i++) {
			const at = (bone: number) =>
				moves
					? new THREE.Quaternion().fromArray(moves.data, (i * moves.bones + bone) * 7 + 3)
					: new THREE.Quaternion().setFromRotationMatrix(this.posedBase.get(this.order[bone])!);
			const { yaw, pitch } = looks.direction(at(chest), at(head));
			sum.yaw += yaw / frames;
			sum.pitch += pitch / frames;
		}
		// Only the one that plays and the still pose come back.
		this.facing.clear();
		this.facing.set(motion, sum);
		return sum;
	}

	/** The posed model-space matrix of a bone (base or added); `null` if unknown. */
	posed(name: string): Promise<THREE.Matrix4 | null> {
		return this.posedChain(name.toLowerCase(), new Set());
	}

	/** `seen`: the added bones on the way here; skins that disagree about a
	 * bone's parent must not make the walk (or its promises) go round. */
	private posedChain(key: string, seen: Set<string>): Promise<THREE.Matrix4 | null> {
		const base = this.posedBase.get(key);
		if (base) return Promise.resolve(base);
		const cached = this.posedExtra.get(key);
		if (cached) return cached;
		const hit = this.posedAdded(key, new Set([...seen, key]));
		this.posedExtra.set(key, hit);
		return hit;
	}

	private async posedAdded(key: string, seen: Set<string>): Promise<THREE.Matrix4 | null> {
		for (const skin of this.skins) {
			const bones = await this.skinBones(skin);
			const b = bones.find((x) => x.name.toLowerCase() === key);
			if (!b) continue;
			const parent = b.parent != null ? bones[b.parent] : undefined;
			const parentKey = parent?.name.toLowerCase();
			if (!parent || !parentKey || seen.has(parentKey)) return boneMatrix(b);
			const parentPosed = this.posedBase.get(parentKey) ?? (await this.posedChain(parentKey, seen));
			if (!parentPosed) return boneMatrix(b);
			const carrier = this.posedBase.has(parentKey) ? parentKey : this.carrier.get(parentKey);
			if (carrier) this.carrier.set(key, carrier);
			this.hangsOn.set(key, parentKey);
			// Keep its bind offset from where the parent rests.
			const local = ((await this.rest(parentKey)) ?? boneMatrix(parent)).invert().multiply(boneMatrix(b));
			return parentPosed.clone().multiply(local);
		}
		return null;
	}
}

/**
 * A relaxed standing pose from the A-pose bind: the upper arms hang a little
 * away from the body, rolled so the elbows bend forward, and the elbows open
 * to a slight bend (the bind already bends them by about 40 degrees).
 * Rotations are in model space about each joint and carry the bone's whole
 * subtree. Returns what it did, for the log.
 */
function standingPose(
	base: Map<string, { bind: THREE.Matrix4; parent: string | null }>,
	posed: Map<string, THREE.Matrix4>
): string[] {
	const notes: string[] = [];
	const children = new Map<string, string[]>();
	for (const [name, b] of base) if (b.parent) children.set(b.parent, [...(children.get(b.parent) ?? []), name]);
	const position = (name: string) => new THREE.Vector3().setFromMatrixPosition(posed.get(name)!);
	const dir = (from: string, to: string) => position(to).sub(position(from)).normalize();
	const rotateSubtree = (name: string, q: THREE.Quaternion) => {
		const pivot = position(name);
		const m = new THREE.Matrix4()
			.makeTranslation(pivot.x, pivot.y, pivot.z)
			.multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
			.multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
		const stack = [name];
		while (stack.length) {
			const n = stack.pop()!;
			posed.get(n)!.premultiply(m);
			stack.push(...(children.get(n) ?? []));
		}
	};
	/** The signed angle from `a` to `b` about `axis` (all unit, a and b normal to it). */
	const angleAbout = (a: THREE.Vector3, b: THREE.Vector3, axis: THREE.Vector3) =>
		Math.atan2(axis.dot(a.clone().cross(b)), a.dot(b));
	const deg = (r: number) => `${Math.round(r / DEG)}°`;
	// Front is where the toes point: +Y in the SC skeletons.
	const front =
		posed.has('lefttoe') && posed.has('leftfoot') ? Math.sign(dir('leftfoot', 'lefttoe').y) || 1 : 1;
	for (const side of ['left', 'right'] as const) {
		const shoulder = `${side}arm`;
		const elbow = `${side}forearm`;
		const wrist = `${side}hand`;
		if (!posed.has(shoulder) || !posed.has(elbow) || !posed.has(wrist)) continue;
		const out = side === 'left' ? -1 : 1;
		const hang = new THREE.Vector3(out * 0.2, front * 0.03, -1).normalize();
		rotateSubtree(shoulder, new THREE.Quaternion().setFromUnitVectors(dir(shoulder, elbow), hang));
		// Roll the upper arm about itself until the elbow hinge lies across
		// the body, so the forearm bends towards the front.
		const upper = dir(shoulder, elbow);
		const hinge = upper.clone().cross(dir(elbow, wrist)).normalize();
		const across = new THREE.Vector3(front, 0, 0).projectOnPlane(upper).normalize();
		const roll = angleAbout(hinge, across, upper);
		rotateSubtree(shoulder, new THREE.Quaternion().setFromAxisAngle(upper, roll));
		// Open (or close) the elbow to a slight bend.
		const bend = upper.angleTo(dir(elbow, wrist));
		const target = 14 * DEG;
		rotateSubtree(elbow, new THREE.Quaternion().setFromAxisAngle(across, target - bend));
		notes.push(`${side} arm: roll ${deg(roll)}, elbow ${deg(bend)} -> ${deg(target)}`);
	}
	return notes;
}
