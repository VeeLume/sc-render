// From a scene's parts to three.js: every item on its bone, node or port, one
// mesh per node and material.
import * as THREE from 'three';
import { FaceField, faceOffsets, moveVertices } from './face';
import type { Library } from './library';
import { buildMaterial } from './materials';
import { hairCasters, softEdges } from './materials/hair';
import { rank } from './renderer';
import { CharacterRig, boneMatrix } from './rig';
import type { BoneInfo, MeshShape, ModelInfo, PartLook, ScenePart, SubMaterialInfo } from './types';

/** What blends on a head, from the skin outwards; all else (a visor) after it. */
const BLEND_ORDER = { onSkin: -3, brows: -2, hair: -1 };

/** A character's colour overrides by item GUID. */
export type Looks = Map<string, PartLook>;

/** What one mesh is made of: all submeshes that share a node and a material. */
interface Surface {
	sm: ModelInfo['submeshes'][number];
	sub: SubMaterialInfo | undefined;
	parts: Uint32Array[];
	material: Promise<THREE.Material | null>;
}

/** A piece's files, read, with its materials on their way. */
interface LoadedPiece {
	info: ModelInfo;
	buffer: ArrayBuffer;
	mtlPath: string | null | undefined;
	subs: SubMaterialInfo[];
	surfaces: Surface[];
}
type Loading = Map<ScenePart['pieces'][number], Promise<LoadedPiece>>;

/**
 * A scene tree drawn unposed, in its root's own frame (a ship and its
 * loadout), with a cell's assembly and materials. An attachment's holder
 * group carries `userData.port`, and `userData.bone` where it moves with one.
 */
export async function buildScene(lib: Library, root: ScenePart, log: string[]): Promise<THREE.Group> {
	const rig = new CharacterRig(lib, root);
	await rig.init(false);
	return assemble(lib, root, log, rig, new Map(), true);
}

/**
 * An item with everything attached to it, on a character's bones. All its
 * files are asked for at once; the building then goes in order. `ship`: the
 * root is a hull.
 */
export function assemble(lib: Library, root: ScenePart, log: string[], character: CharacterRig, looks: Looks, ship = false): Promise<THREE.Group> {
	const loading: Loading = new Map();
	// A model used many times crosses the bridge once.
	const models = new Map<string, ReturnType<Library['model']>>();
	const walk = (item: ScenePart) => {
		if (item.skeleton) void lib.skeleton(item.skeleton);
		for (const piece of item.pieces) {
			const key = piece.geometry.toLowerCase();
			let model = models.get(key);
			if (!model) models.set(key, (model = lib.model(piece.geometry)));
			const loaded = loadPiece(lib, item, piece, model, looks.get(item.guid));
			// Reported when its turn comes.
			loaded.catch(() => {});
			loading.set(piece, loaded);
			if (character.posing && key.endsWith('.skin')) void lib.skeleton(piece.geometry);
		}
		for (const at of item.attachments) walk(at.part);
	};
	walk(root);
	return buildItem(lib, root, log, 0, character, looks, loading, undefined, ship);
}

async function loadPiece(
	lib: Library,
	item: ScenePart,
	piece: ScenePart['pieces'][number],
	model: ReturnType<Library['model']>,
	look?: PartLook
): Promise<LoadedPiece> {
	const { info, buffer } = await model;
	const mtlPath = look?.material_file ?? piece.material ?? info.material;
	const subs = (mtlPath && (await lib.material(mtlPath))?.submaterials) || [];
	const palette = item.palette ? { entries: item.palette, decal: item.palette_decal } : undefined;
	// A file that is one material, not a list (its only entry has no name),
	// covers the whole mesh, whatever its submeshes are numbered.
	const single = subs.length === 1 && !subs[0].name ? subs[0] : null;
	const indices = new Uint32Array(buffer, info.indices_offset, info.index_count);
	const materials = new Map<number, Promise<THREE.Material | null>>();
	// One mesh for all that share a node and a material: an undersuit comes in
	// some 90 submeshes of eight materials, each drawn once for every lamp.
	const surfaces = new Map<string, Surface>();
	for (const sm of info.submeshes) {
		// Zones that something worn covers.
		if (sm.zone != null && item.hidden_zones.includes(sm.zone)) continue;
		const id = single ? 0 : sm.material;
		const key = `${sm.node}|${id}`;
		const part = indices.subarray(sm.first_index, sm.first_index + sm.index_count);
		const same = surfaces.get(key);
		if (same) {
			same.parts.push(part);
			continue;
		}
		const sub = single ?? subs[id];
		let material = materials.get(id);
		if (!material) {
			const own = look && (single || look.submaterials.includes(id)) ? look : undefined;
			material = sub ? buildMaterial(lib, sub, palette, own) : Promise.resolve(null);
			material.catch(() => {});
			materials.set(id, material);
		}
		surfaces.set(key, { sm, sub, parts: [part], material });
	}
	return { info, buffer, mtlPath, subs, surfaces: [...surfaces.values()] };
}

/** A saved character's face, for the head and what it carries. */
interface Face {
	shapes: MeshShape[];
	field: FaceField;
}

/** By the shape of the head, which a host keeps while it changes the clothes. */
const fields = new WeakMap<MeshShape, FaceField>();

function joined(parts: Uint32Array[]): Uint32Array<ArrayBuffer> {
	const all = new Uint32Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.length;
	}
	return all;
}

/** Metres; hair no larger than this (lashes, brows) casts no shadow. */
const HAIR_SIZE = 0.09;

/**
 * An item and, recursively, what is attached to it. Each attachment hangs on
 * a bone of the item's skeleton (or one a worn skin adds to it) or, failing
 * that, a node of its geometry (a .cga helper); it is drawn with its own
 * palette, not its parent's.
 */
async function buildItem(
	lib: Library,
	item: ScenePart,
	log: string[],
	depth: number,
	character: CharacterRig,
	looks: Looks,
	loading: Loading,
	/** The face of the head this hangs on. */
	face?: Face,
	hull = false
): Promise<THREE.Group> {
	const pad = '  '.repeat(depth);
	log.push(`${pad}${item.record}`);
	const group = new THREE.Group();
	const look = looks.get(item.guid);
	for (const piece of item.pieces) {
		const key = piece.geometry.toLowerCase();
		// One unreadable file (a reference to a missing one) must not blank the
		// whole scene.
		const loaded = await loading.get(piece)!.catch((e: unknown) => {
			log.push(`${pad}  ${piece.geometry}: not drawn (${e})`);
			return null;
		});
		if (!loaded) continue;
		const { info, buffer, mtlPath, subs } = loaded;
		const headShape = look?.shapes.find((s) => s.geometry === key && s.offsets.length === info.vertex_count * 3);
		if (look && headShape) {
			const base = new Float32Array(buffer, info.positions_offset, info.vertex_count * 3);
			const field = fields.get(headShape) ?? new FaceField(base, headShape.offsets);
			fields.set(headShape, field);
			face = { shapes: look.shapes, field };
		}
		log.push(`${pad}  ${piece.geometry.split('/').pop()}: ${info.vertex_count} vertices, ${info.index_count / 3} triangles`);
		log.push(`${pad}    material ${mtlPath ?? '—'}: ${subs.length} submaterials`);
		// A weighted skin on a posing character binds to the posed skeleton.
		const skin =
			character.posing && info.joints_offset != null && piece.geometry.toLowerCase().endsWith('.skin')
				? { geometry: key, bones: await character.skinBones(piece.geometry), rig: character }
				: undefined;
		group.add(await buildModel(loaded, depth ? [] : log, skin, face && { ...face, geometry: key }));
	}
	if (!item.attachments.length) return group;
	const bones = item.skeleton ? await lib.skeleton(item.skeleton) : [];
	for (const at of item.attachments) {
		const name = at.bone.toLowerCase();
		let bone = name ? bones.find((b) => b.name.toLowerCase() === name) : undefined;
		// Only a part on a character skeleton can use a worn skin's bones.
		if (name && !bone && item.skeleton) bone = await character.find(name);
		let anchor: THREE.Object3D | undefined;
		const posed = name && character.posing && item.skeleton ? await character.posed(name) : null;
		if (!name) {
			// Skinned to this part's skeleton: bind pose, at its origin.
			anchor = group;
		} else if (posed) {
			// On a posing character the bone is where the pose put it.
			anchor = new THREE.Object3D();
			await character.follow(name, anchor.matrix);
			anchor.matrixAutoUpdate = false;
			group.add(anchor);
		} else if (bone) {
			anchor = new THREE.Object3D();
			anchor.position.set(...bone.position);
			anchor.quaternion.set(...bone.rotation);
			group.add(anchor);
		} else {
			group.traverse((o) => {
				if (!anchor && !(o as THREE.Mesh).isMesh && o.name.toLowerCase() === name) anchor = o;
			});
			// Some ports of a ship name a node its hull does not have; their
			// offset is from the ship's origin.
			if (hull) anchor ??= group;
		}
		if (!anchor) {
			log.push(`${pad}  ${at.part.record}: no bone or node ${at.bone}`);
			continue;
		}
		const on = name ? `${at.bone} (${bone || posed ? 'bone' : 'node'})` : 'its skeleton (skinned)';
		log.push(`${pad}  on ${on}${at.item_helper ? ` by its ${at.item_helper}` : ''}:`);
		const child = await buildItem(lib, at.part, log, depth + 1, character, looks, loading, face);
		// The port's offset, then the child moved so its own helper (not its
		// origin) sits on the port.
		const holder = new THREE.Group();
		if (at.port) holder.userData.port = at.port;
		if (posed) holder.userData.bone = name;
		holder.position.set(...at.offset_position);
		holder.quaternion.set(...at.offset_rotation);
		if (at.item_helper) {
			const h = await helperMatrix(lib, at.part, child, at.item_helper);
			if (h) {
				child.matrix.copy(h.invert());
				child.matrixAutoUpdate = false;
			} else log.push(`${pad}  ${at.part.record}: no helper ${at.item_helper}`);
		}
		holder.add(child);
		anchor.add(holder);
	}
	return group;
}

/**
 * An item's helper (a bone of its skeleton, else a node of its geometry) in
 * the item's own space.
 */
async function helperMatrix(lib: Library, part: ScenePart, group: THREE.Object3D, name: string): Promise<THREE.Matrix4 | null> {
	const lower = name.toLowerCase();
	if (part.skeleton) {
		const bone = (await lib.skeleton(part.skeleton)).find((b) => b.name.toLowerCase() === lower);
		if (bone)
			return new THREE.Matrix4().compose(
				new THREE.Vector3(...bone.position),
				new THREE.Quaternion(...bone.rotation),
				new THREE.Vector3(1, 1, 1)
			);
	}
	let node: THREE.Object3D | undefined;
	group.traverse((o) => {
		if (!node && !(o as THREE.Mesh).isMesh && o.name.toLowerCase() === lower) node = o;
	});
	if (!node) return null;
	group.updateMatrixWorld(true);
	return new THREE.Matrix4().copy(group.matrixWorld).invert().multiply(node.matrixWorld);
}

/** The box around the vertices `index` uses (positions xyz-packed). */
function indexedBox(positions: Float32Array, index: Uint32Array): THREE.Box3 {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < index.length; i++) {
		const o = index[i] * 3;
		for (let k = 0; k < 3; k++) {
			const v = positions[o + k];
			if (v < min[k]) min[k] = v;
			if (v > max[k]) max[k] = v;
		}
	}
	return index.length
		? new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max))
		: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
}

/**
 * Puts a vertex where the pose has it, as three's `getVertexPosition` for a
 * mesh bound as here, which works its bones out anew for every vertex.
 */
export function posedVertices(mesh: THREE.SkinnedMesh): (i: number, to: THREE.Vector3) => void {
	const { bones, boneInverses } = mesh.skeleton;
	const moved = bones.map((b, k) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, boneInverses[k]));
	const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
	const [rest, by] = [new THREE.Vector3(), new THREE.Vector3()];
	return (i, to) => {
		rest.fromBufferAttribute(position, i);
		to.set(0, 0, 0);
		for (let k = 0; k < 4; k++) {
			const weight = skinWeight.getComponent(i, k);
			if (weight) to.addScaledVector(by.copy(rest).applyMatrix4(moved[skinIndex.getComponent(i, k)]), weight);
		}
	};
}

/**
 * Bounds of the triangles that draw, in world space. Every submesh shares the
 * file's whole vertex buffer, so three's own bounding boxes would include
 * other nodes' and proxies' vertices; walk the indices instead.
 */
export function visibleBounds(root: THREE.Object3D): THREE.Box3 {
	const box = new THREE.Box3();
	const v = new THREE.Vector3();
	root.updateMatrixWorld(true);
	root.traverse((o) => {
		const mesh = o as THREE.Mesh;
		if (!mesh.isMesh || !mesh.visible) return;
		const pos = mesh.geometry.getAttribute('position');
		const idx = mesh.geometry.getIndex();
		if (!idx) return;
		// A skinned vertex counts where the pose put it.
		const posed = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? posedVertices(mesh as THREE.SkinnedMesh) : null;
		// Some six triangles share a vertex.
		const seen = new Uint8Array(pos.count);
		for (const i of idx.array) {
			if (seen[i]) continue;
			seen[i] = 1;
			if (posed) posed(i, v);
			else v.fromBufferAttribute(pos, i);
			box.expandByPoint(v.applyMatrix4(mesh.matrixWorld));
		}
	});
	return box;
}

/**
 * The strips of a hair mesh (triangles that share vertices) from its middle
 * outwards. Strands blend in the order they are drawn, and hair is mostly seen
 * from outside. A strip stays whole: its triangles among another's show as
 * tiles.
 */
function outwards(positions: Float32Array, indices: Uint32Array): Uint32Array<ArrayBuffer> {
	const middle = indexedBox(positions, indices).getCenter(new THREE.Vector3());
	const link = new Map<number, number>();
	const strip = (v: number): number => {
		let at = v;
		for (let up = link.get(at); up !== undefined && up !== at; up = link.get(at)) {
			link.set(at, link.get(up) ?? up);
			at = up;
		}
		return at;
	};
	for (let i = 0; i < indices.length; i += 3) {
		const to = strip(indices[i]);
		link.set(to, to);
		link.set(strip(indices[i + 1]), to);
		link.set(strip(indices[i + 2]), to);
	}
	const strips = new Map<number, { corners: number[]; far: number }>();
	const at = new THREE.Vector3();
	for (let i = 0; i < indices.length; i++) {
		const key = strip(indices[i]);
		let s = strips.get(key);
		if (!s) strips.set(key, (s = { corners: [], far: 0 }));
		s.corners.push(indices[i]);
		s.far += at.fromArray(positions, indices[i] * 3).distanceTo(middle);
	}
	const order = [...strips.values()].sort((a, b) => a.far / a.corners.length - b.far / b.corners.length);
	return Uint32Array.from(order.flatMap((s) => s.corners));
}

/**
 * Which way v of the texture runs at every vertex: along the strands of a hair
 * card. Told from each triangle by itself, a strip shines in tiles.
 */
function strandsAlong(positions: Float32Array, uvs: Float32Array, indices: Uint32Array): Float32Array<ArrayBuffer> {
	const along = new Float32Array(positions.length);
	for (let i = 0; i < indices.length; i += 3) {
		const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
		const [du1, dv1] = [uvs[b * 2] - uvs[a * 2], uvs[b * 2 + 1] - uvs[a * 2 + 1]];
		const [du2, dv2] = [uvs[c * 2] - uvs[a * 2], uvs[c * 2 + 1] - uvs[a * 2 + 1]];
		const way = Math.sign(du1 * dv2 - du2 * dv1);
		for (let axis = 0; axis < 3; axis++) {
			const from = positions[a * 3 + axis];
			const step = way * ((positions[c * 3 + axis] - from) * du1 - (positions[b * 3 + axis] - from) * du2);
			for (const v of [a, b, c]) along[v * 3 + axis] += step;
		}
	}
	for (let v = 0; v < along.length; v += 3) {
		const size = Math.hypot(along[v], along[v + 1], along[v + 2]) || 1;
		for (let axis = 0; axis < 3; axis++) along[v + axis] /= size;
	}
	return along;
}

/** A skin's own bone list and the character rig its bones join (by name). */
interface SkinBinding {
	/** The skin's file, lower case. */
	geometry: string;
	bones: BoneInfo[];
	rig: CharacterRig;
}

async function buildModel(
	{ info, buffer: buf, subs, surfaces }: LoadedPiece,
	log: string[],
	skin?: SkinBinding,
	face?: Face & { geometry: string }
) {
	const n = info.vertex_count;
	let positions = new Float32Array(buf, info.positions_offset, n * 3);
	let normals = info.normals_offset != null ? new Float32Array(buf, info.normals_offset, n * 3) : null;
	const indices = new Uint32Array(buf, info.indices_offset, info.index_count);
	if (face) {
		const offsets = faceOffsets(face.geometry, positions, face.shapes, face.field);
		({ positions, normals } = moveVertices(positions, normals, indices, offsets));
	}
	const onFace = !!skin?.bones.some((b) => /^facial_/i.test(b.name));
	if (onFace && !face) {
		// An animation writes into them; the file's own are kept for the next show.
		positions = positions.slice();
		normals = normals && normals.slice();
	}
	const geomAttrs: Record<string, THREE.BufferAttribute> = {
		position: new THREE.BufferAttribute(positions, 3)
	};
	if (normals) geomAttrs.normal = new THREE.BufferAttribute(normals, 3);
	if (info.uvs_offset != null) geomAttrs.uv = new THREE.BufferAttribute(new Float32Array(buf, info.uvs_offset, n * 2), 2);
	// Raw vertex colour under its own name: `color` would make three tint the
	// diffuse with it; LayerBlend decodes decal coordinates from it instead.
	if (info.colors_offset != null)
		geomAttrs.scColor = new THREE.BufferAttribute(new Uint8Array(buf, info.colors_offset, n * 4), 4, true);
	if (geomAttrs.uv && subs.some((s) => s.shader === 'HairPBR'))
		geomAttrs.scAlong = new THREE.BufferAttribute(strandsAlong(positions, geomAttrs.uv.array as Float32Array, indices), 3);
	let skeleton: THREE.Skeleton | null = null;
	/** Around the whole piece at rest, for a skinned one. */
	const around = new THREE.Sphere();
	if (skin && info.joints_offset != null && info.weights_offset != null) {
		geomAttrs.skinIndex = new THREE.BufferAttribute(new Uint16Array(buf, info.joints_offset, n * 4), 4);
		geomAttrs.skinWeight = new THREE.BufferAttribute(new Uint8Array(buf, info.weights_offset, n * 4), 4, true);
		// The skin's bones, placed where the rig poses them; inverse binds
		// from where the rig rests them. Bones outside the scene graph keep
		// the matrixWorld set here.
		const bones = await Promise.all(
			skin.bones.map(async (b) => {
				const bone = new THREE.Bone();
				bone.name = b.name;
				bone.matrixAutoUpdate = false;
				if (!(await skin.rig.follow(b.name, bone.matrixWorld))) bone.matrixWorld.copy(boneMatrix(b));
				return bone;
			})
		);
		skeleton = new THREE.Skeleton(
			bones,
			await Promise.all(skin.bones.map(async (b) => ((await skin.rig.rest(b.name)) ?? boneMatrix(b)).invert()))
		);
		new THREE.Box3().setFromBufferAttribute(geomAttrs.position).getBoundingSphere(around);
		if (onFace) skin.rig.expression.add({ geometry: skin.geometry, position: geomAttrs.position, normal: geomAttrs.normal ?? null, indices });
	}

	// Node tree; transforms are parent-relative 3×4 row-major.
	const nodes = info.nodes.map((nd) => {
		const o = new THREE.Object3D();
		o.name = nd.name;
		const t = nd.transform;
		o.matrix.set(t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], 0, 0, 0, 1);
		o.matrixAutoUpdate = false;
		return o;
	});
	const root = new THREE.Group();
	nodes.forEach((o, i) => {
		const p = info.nodes[i].parent;
		(p != null && nodes[p] ? nodes[p] : root).add(o);
	});

	let skipped = 0;
	for (const { sm, sub, parts, material: loading } of surfaces) {
		const material = await loading;
		if (!material) {
			skipped += parts.length;
			continue;
		}
		const g = new THREE.BufferGeometry();
		for (const [k, a] of Object.entries(geomAttrs)) g.setAttribute(k, a);
		let own = parts.length > 1 ? joined(parts) : parts[0];
		if (softEdges.has(material)) own = outwards(geomAttrs.position.array as Float32Array, own);
		g.setIndex(new THREE.BufferAttribute(own, 1));
		// The mesh's own bounds: three would take the whole shared buffer's,
		// which defeats frustum culling and instance culling.
		g.boundingBox = indexedBox(geomAttrs.position.array as Float32Array, own);
		g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
		for (const layer of [material, softEdges.get(material)]) {
			if (!layer) continue;
			rank(layer);
			let mesh: THREE.Mesh;
			if (skeleton) {
				const skinned = new THREE.SkinnedMesh(g, layer);
				// Model-space bones: no bind transform of the mesh's own.
				skinned.bindMode = THREE.DetachedBindMode;
				skinned.bind(skeleton, new THREE.Matrix4());
				skinned.frustumCulled = false;
				// Only for the order see-through meshes are drawn in. Left out, three
				// skins every vertex of the piece here, for each of its meshes.
				skinned.boundingSphere = around;
				mesh = skinned;
			} else {
				mesh = new THREE.Mesh(g, layer);
			}
			mesh.name = sub?.name ?? `sub${sm.material}`;
			const caster = hairCasters.get(layer);
			if (caster && g.boundingSphere!.radius > HAIR_SIZE) mesh.customDepthMaterial = caster;
			// Brows come with a coat under them; hair hangs over both.
			if (layer !== material) mesh.renderOrder = subs.some((x) => x.features.includes('HAIR_COAT')) ? BLEND_ORDER.brows : BLEND_ORDER.hair;
			else if (layer.userData.onSkin) mesh.renderOrder = BLEND_ORDER.onSkin;
			(sm.node != null && nodes[sm.node] ? nodes[sm.node] : root).add(mesh);
		}
	}
	log.push(`${info.submeshes.length - skipped} submeshes drawn, ${skipped} skipped (proxy / NoDraw)`);
	for (const [i, sub] of subs.entries()) log.push(`  [${i}] ${sub.name} · ${sub.shader} · ${sub.features.join(' ')}`);
	return root;
}
