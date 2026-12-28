// How far parts of a figure are from each other, from the items on it and from
// the floor, measured on the triangles as drawn.
import * as THREE from 'three';
// All of it: the renderer of a commit before it had them has to load too (`--against`).
import * as sc from '@veelume/sc-render';

type PosedBone = sc.PosedBone;

/** The bone each part begins at; it goes on to where the next one does. */
const PARTS: Record<string, string> = {
	head: 'head',
	neck: 'neck',
	chest: 'spine2',
	belly: 'spine',
	hips: 'hips',
	...Object.fromEntries(
		['left', 'right'].flatMap((side) =>
			Object.entries({ shoulder: 'shoulder', 'upper arm': 'arm', forearm: 'forearm', hand: 'hand', thigh: 'upleg', shin: 'leg', foot: 'foot' }).map(
				([name, bone]) => [`${side} ${name}`, side + bone]
			)
		)
	)
};
const FINGERS: Record<string, string> = { thumb: 'thumb', index: 'index', middle: 'middle', ring: 'ring', little: 'pinky' };
const FLOOR = 'floor';
/** Metres that count as touching. */
const TOUCHING = 0.002;

/** The bone a part begins at, by its name or the bone's own. */
export function boneOf(name: string, bones: Map<string, PosedBone>): string | null {
	const lower = name.toLowerCase().trim();
	const [, side, finger] = /^(left|right) (\w+)$/.exec(lower) ?? [];
	const bone = PARTS[lower] ?? (FINGERS[finger] ? `${side}hand${FINGERS[finger]}1` : lower);
	return bones.has(bone) ? bone : null;
}

const place = (b: PosedBone) => new THREE.Vector3().setFromMatrixPosition(b.at);

/** About the middle of the part that begins at `bone`. */
export function middleOf(bone: string, bones: Map<string, PosedBone>): THREE.Vector3 {
	const own = bones.get(bone)!;
	if (bone === 'head' && own.bind) {
		// Its bone is where it sits on the neck.
		const turned = own.at.clone().multiply(new THREE.Matrix4().extractRotation(own.bind).invert());
		return new THREE.Vector3(0, 0.03, 0.04).applyMatrix4(turned);
	}
	const next = bone.replace(/hand$/, 'handmiddle1').replace(/foot$/, 'toe');
	const to = next !== bone && bones.get(next);
	return to ? place(own).lerp(place(to), 0.8) : place(own);
}

/** Triangles, nine numbers each, and their corners once each. */
interface Surface {
	triangles: Float32Array;
	points: THREE.Vector3[];
	box: THREE.Box3;
}

/** Hair, glass and decals have nothing to touch. */
function solid(mesh: THREE.Mesh): boolean {
	const material = mesh.material as THREE.Material;
	return !material.transparent && !material.userData.noShadow && !mesh.customDepthMaterial;
}

/** The triangles of `figure` that `wanted` says yes to, by what they hang on: a bone, or a held item by its number. */
function surface(figure: THREE.Object3D, wanted: (on: string | number) => boolean): Surface {
	const triangles: number[] = [];
	const points: THREE.Vector3[] = [];
	const box = new THREE.Box3();
	figure.updateWorldMatrix(true, true);
	const toFigure = figure.matrixWorld.clone().invert();
	const read = (mesh: THREE.Mesh, on: string | number | null) => {
		const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh && typeof on !== 'number' ? (mesh as THREE.SkinnedMesh) : null;
		if (!skinned && (on === null || !wanted(on))) return;
		const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
		const names = skinned?.skeleton.bones.map((b) => wanted(b.name.toLowerCase()));
		/** Whether the bone that has most of a corner is wanted. */
		const has = (i: number) => {
			if (!names) return true;
			let most = 0;
			for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, most)) most = k;
			return names[skinIndex.getComponent(i, most)];
		};
		const posed = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? sc.posedVertices(mesh as THREE.SkinnedMesh) : null;
		const toOwn = toFigure.clone().multiply(mesh.matrixWorld);
		const at = new Map<number, THREE.Vector3>();
		const point = (i: number) => {
			let p = at.get(i);
			if (!p) {
				at.set(i, (p = new THREE.Vector3()));
				if (posed) posed(i, p);
				else p.fromBufferAttribute(position, i);
				points.push(p.applyMatrix4(toOwn));
				box.expandByPoint(p);
			}
			return p;
		};
		const index = mesh.geometry.index!.array;
		for (let i = 0; i < index.length; i += 3) {
			if (!has(index[i]) || !has(index[i + 1]) || !has(index[i + 2])) continue;
			for (let k = i; k < i + 3; k++) triangles.push(...point(index[k]).toArray());
		}
	};
	const walk = (o: THREE.Object3D, on: string | number | null) => {
		const held = /^held (\d+)$/.exec(o.userData.port ?? '');
		if (held) on = +held[1];
		else if (o.userData.bone && typeof on !== 'number') on = o.userData.bone as string;
		const mesh = o as THREE.Mesh;
		if (mesh.isMesh && mesh.visible && solid(mesh)) read(mesh, on);
		for (const c of o.children) walk(c, on);
	};
	walk(figure, null);
	return { triangles: new Float32Array(triangles), points, box };
}

/** The box around a figure as it stands, its hair left out. */
export const boundsOf = (figure: THREE.Object3D): THREE.Box3 => surface(figure, () => true).box;

/**
 * The nearest place of `to` for each of `points`, where that is nearer than
 * `limit`; `each` says how near the next has to be.
 */
function nearest(points: THREE.Vector3[], to: Surface, limit: number, each: (p: THREE.Vector3, at: THREE.Vector3, far: number) => number) {
	const count = to.triangles.length / 9;
	const triangles: THREE.Triangle[] = [];
	const around = new Float32Array(count * 4);
	const sphere = new THREE.Sphere();
	for (let t = 0; t < count; t++) {
		const corner = (k: number) => new THREE.Vector3().fromArray(to.triangles, (t * 3 + k) * 3);
		const triangle = new THREE.Triangle(corner(0), corner(1), corner(2));
		triangles.push(triangle);
		sphere.setFromPoints([triangle.a, triangle.b, triangle.c]);
		around.set([...sphere.center.toArray(), sphere.radius], t * 4);
	}
	const [found, at] = [new THREE.Vector3(), new THREE.Vector3()];
	for (const p of points) {
		let far = limit;
		if (to.box.distanceToPoint(p) >= far) continue;
		let hit = false;
		for (let t = 0, m = 0; t < count; t++, m += 4) {
			const reach = far + around[m + 3];
			const [x, y, z] = [around[m] - p.x, around[m + 1] - p.y, around[m + 2] - p.z];
			if (x * x + y * y + z * z >= reach * reach) continue;
			triangles[t].closestPointToPoint(p, found);
			const d = found.distanceTo(p);
			if (d >= far) continue;
			far = d;
			at.copy(found);
			hit = true;
		}
		if (hit) limit = each(p, at, far);
	}
}

/** How often a surface goes around a point: near 1 inside and 0 outside, also when a part is open where the next begins. */
function windings(p: THREE.Vector3, { triangles: t }: Surface): number {
	let sum = 0;
	for (let i = 0; i < t.length; i += 9) {
		const [ax, ay, az] = [t[i] - p.x, t[i + 1] - p.y, t[i + 2] - p.z];
		const [bx, by, bz] = [t[i + 3] - p.x, t[i + 4] - p.y, t[i + 5] - p.z];
		const [cx, cy, cz] = [t[i + 6] - p.x, t[i + 7] - p.y, t[i + 8] - p.z];
		const [a, b, c] = [Math.hypot(ax, ay, az), Math.hypot(bx, by, bz), Math.hypot(cx, cy, cz)];
		const volume = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
		const rest = a * b * c + (ax * bx + ay * by + az * bz) * c + (bx * cx + by * cy + bz * cz) * a + (cx * ax + cy * ay + cz * az) * b;
		sum += 2 * Math.atan2(volume, rest);
	}
	return sum / (4 * Math.PI);
}

/** How far apart two are, below 0 how deep one is in the other, and the way `a` has to go for them to just touch there. */
function between(a: Surface, b: Surface): { apart: number; way: THREE.Vector3 } {
	const way = new THREE.Vector3();
	const pairs = [[a, b, 1], [b, a, -1]] as const;
	let deep = 0;
	for (const [from, to, sign] of pairs) {
		const inside = from.points.filter((p) => to.box.containsPoint(p) && Math.abs(windings(p, to)) > 0.5);
		nearest(inside, to, Infinity, (p, at, far) => {
			if (far > deep) {
				deep = far;
				way.copy(at).sub(p).multiplyScalar(sign);
			}
			return Infinity;
		});
	}
	if (deep) return { apart: -deep, way };
	let apart = Infinity;
	for (const [from, to, sign] of pairs)
		nearest(from.points, to, apart, (p, at, far) => {
			way.copy(at).sub(p).multiplyScalar(sign);
			return (apart = far);
		});
	return { apart, way };
}

/** For each pair of names a line that says how far apart they are. `items` are what the figure holds, in order. */
export function touches(figure: THREE.Object3D, bones: Map<string, PosedBone>, items: string[], pairs: [string, string][]): string[] {
	const starts = new Set(Object.values(PARTS));
	const surfaces = new Map<string, Surface>();
	const named = (name: string): Surface => {
		const known = surfaces.get(name);
		if (known) return known;
		const bone = boneOf(name, bones);
		const item = bone ? -1 : items.findIndex((i) => i.toLowerCase().includes(name.toLowerCase()));
		if (!bone && item < 0) throw new Error(`touch: no part or held item ${name}. There are ${Object.keys(PARTS).join(', ')}, left index and so on, any bone, and ${FLOOR}`);
		const found = surface(figure, (on) => {
			if (typeof on === 'number') return on === item;
			for (let b: string | null = bone && on; b; b = bones.get(b)?.parent ?? null) {
				if (b === bone) return true;
				if (starts.has(b)) return false;
			}
			return false;
		});
		if (!found.points.length) throw new Error(`touch: ${name} has nothing to measure on`);
		surfaces.set(name, found);
		return found;
	};
	return pairs.map((pair) => {
		// The floor stays where it is.
		const [a, b] = pair[0] === FLOOR ? [pair[1], pair[0]] : pair;
		const low = b === FLOOR ? named(a).box.min.z : 0;
		const { apart, way } = b === FLOOR ? { apart: low, way: new THREE.Vector3(0, 0, -low) } : between(named(a), named(b));
		if (Math.abs(apart) < TOUCHING) return `${a} touches ${b}`;
		const move = way.toArray().map((x) => +x.toFixed(3) || 0).join(', ');
		return `${a} is ${(Math.abs(apart) * 100).toFixed(1)} cm ${apart < 0 ? 'inside' : 'from'} ${b}; moved by [${move}] it touches`;
	});
}
