// Made-up things to draw where no game is installed: a sphere per kind of
// material with every texture slot filled, so each patched shader compiles
// and draws. Nothing here is the game's.
import type { MaterialInfo, ModelInfo, RenderSource, SceneItem, ScenePaletteEntry, SubMaterialInfo, TextureData } from '@veelume/sc-render';

interface Kind {
	shader: string;
	features: string[];
	layers?: number;
	opacity?: number;
	/** Its layers name a file that is not there. */
	lost?: boolean;
}
/** The file `material` cannot read. */
const LOST = 'lost.mtl';
const KINDS: Record<string, Kind> = {
	illum: { shader: 'Illum', features: ['VERTCOLORS', 'SPECULAR_MAP', 'DECAL', 'DETAIL_MAPPING'] },
	layerblend: { shader: 'LayerBlend_V2', features: ['BLENDLAYER', 'WEAR_LAYER', 'STENCIL_MAP', 'IRIDESCENCE', 'VERTCOLORS'], layers: 4 },
	lostlayer: { shader: 'LayerBlend_V2', features: [], layers: 1, lost: true },
	hardsurface: { shader: 'HardSurface', features: ['STENCIL_MAP', 'WEAR_LAYER', 'SECONDARY_LAYER', 'WEAR_DIRT_AO_VERTEX'], layers: 3 },
	glass: { shader: 'GlassPBR', features: [], opacity: 0.4 },
	organic: { shader: 'Organic', features: ['BLEND_MAP', 'USE_DETAIL_MAPS'] },
	hair: { shader: 'HairPBR', features: ['CARD_ID_MAP'] },
	haircap: { shader: 'HairPBR', features: ['HAIR_CAP'] },
	skin: { shader: 'HumanSkin_V2', features: ['TRANSMITTANCE_LIGHTING', 'USE_DETAIL_MAPS'] },
	eye: { shader: 'Eye', features: [] },
	decal: { shader: 'MeshDecal', features: ['STENCIL_MAP', 'DECAL_OPACITY_MAP'], opacity: 0.8 }
};
export const SPHERES = Object.keys(KINDS);

const [ROWS, COLUMNS, RADIUS] = [32, 64, 0.2];

function model(): { info: ModelInfo; buffer: ArrayBuffer } {
	const [positions, normals, uvs, colors, indices]: number[][] = [[], [], [], [], []];
	for (let r = 0; r <= ROWS; r++)
		for (let c = 0; c <= COLUMNS; c++) {
			const [a, b] = [(r / ROWS) * Math.PI, (c / COLUMNS) * 2 * Math.PI];
			const normal = [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)];
			normals.push(...normal);
			positions.push(...normal.map((v) => v * RADIUS));
			uvs.push((c / COLUMNS) * 2, r / ROWS);
			colors.push(128, 128, 128, 255);
			const [i, below] = [r * (COLUMNS + 1) + c, (r + 1) * (COLUMNS + 1) + c];
			if (r < ROWS && c < COLUMNS) indices.push(i, below, i + 1, i + 1, below, below + 1);
		}
	const parts = [new Float32Array(positions), new Float32Array(normals), new Float32Array(uvs), new Uint8Array(colors), new Uint32Array(indices)];
	const offsets: number[] = [];
	let size = 0;
	for (const p of parts) {
		offsets.push(size);
		size += p.byteLength;
	}
	const bytes = new Uint8Array(size);
	parts.forEach((p, i) => bytes.set(new Uint8Array(p.buffer), offsets[i]));
	const info: ModelInfo = {
		path: 'sphere.cgf',
		level: 0,
		material: null,
		vertex_count: positions.length / 3,
		index_count: indices.length,
		positions_offset: offsets[0],
		normals_offset: offsets[1],
		uvs_offset: offsets[2],
		colors_offset: offsets[3],
		joints_offset: null,
		weights_offset: null,
		indices_offset: offsets[4],
		byte_length: size,
		nodes: [{ name: 'root', parent: null, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }],
		submeshes: [{ material: 0, node: 0, first_index: 0, index_count: indices.length, zone: null }]
	};
	return { info, buffer: bytes.buffer };
}

/** A checker in colours that follow from the name; as a normal map, a grid of dimples. */
function texture(path: string, kind: string, size: number): TextureData {
	let seed = 7;
	for (const c of path) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
	const tone = [0, 8, 16].map((s) => 90 + ((seed >> s) & 127));
	const levels: Uint8Array[] = [];
	for (let w = size; w >= 1; w >>= 1) {
		const data = new Uint8Array(w * w * 4);
		for (let i = 0; i < w * w; i++) {
			const [u, v] = [((i % w) + 0.5) / w, (Math.floor(i / w) + 0.5) / w];
			if (kind === 'normal' || kind === 'normal_gloss') {
				const [x, y] = [Math.sin(u * 50) * 0.3, Math.sin(v * 50) * 0.3];
				data.set([128 + x * 127, 128 + y * 127, kind === 'normal' ? 128 + Math.sqrt(1 - x * x - y * y) * 127 : 150, 255], i * 4);
			} else {
				const light = (Math.floor(u * 8) + Math.floor(v * 8)) % 2;
				data.set([...tone.map((t) => (light ? t : t >> 1)), light ? 255 : 160], i * 4);
			}
		}
		levels.push(data);
	}
	return { width: size, height: size, srgb: kind === 'color', skipped: 0, levels };
}

/** `<kind>.mtl`, or the material of one of its layers. */
function material(path: string): MaterialInfo {
	if (path === LOST) throw new Error('no such file');
	const kind: Kind = KINDS[path.replace('.mtl', '')] ?? { shader: 'Layer', features: [] };
	const only: SubMaterialInfo = {
		name: 'only',
		shader: kind.shader,
		features: kind.features,
		diffuse: [0.6, 0.6, 0.6],
		specular: [0.04, 0.04, 0.04],
		emissive: [0, 0, 0],
		linked_glow: 0,
		opacity: kind.opacity ?? 1,
		shininess: 180,
		alpha_test: 0,
		textures: Array.from({ length: 17 }, (_, i) => ({ slot: `TexSlot${i + 1}`, file: `${path}_${i + 1}${i === 1 ? '_ddna' : '_diff'}.tif`, tiling: [1, 1] })),
		layers: ['Primary', 'Secondary', 'Tertiary', 'Wear'].slice(0, kind.layers ?? 0).map((name, i) => ({
			name,
			path: kind.lost ? LOST : `layer${i}.mtl`,
			submaterial: 'only',
			tint: [1, 1, 1],
			wear_tint: [0.5, 0.5, 0.5],
			gloss_mult: 1,
			wear_gloss: 0.3,
			uv_tiling: 4,
			palette_tint: kind.lost ? 1 : i
		})),
		params: []
	};
	return { path, submaterials: [only] };
}

export const madeUp: RenderSource = {
	model: async () => model(),
	material: async (path) => material(path),
	skeleton: async () => [],
	texture: async (path, kind, max) => texture(path, kind, Math.min(256, max)),
	async hueLut() {
		const [width, height, depth] = [8, 8, 16];
		const data = new Uint8Array(width * height * depth * 4);
		for (let i = 0; i < data.length / 4; i++) data.set([i & 7, (i >> 3) & 7, (i >> 6) & 7, 7].map((v) => v * 36), i * 4);
		return { width, height, depth, data };
	},
	async holo() {
		throw new Error('no holo of a sphere');
	}
};

export function sphere(kind: string): SceneItem {
	if (!(kind in KINDS)) throw new Error(`no sphere: ${kind}`);
	const colour = (...tint: [number, number, number]): ScenePaletteEntry => ({ tint, spec: [60, 60, 60], gloss: 180 });
	const lamp = { radius: 10, fov: 60 };
	return {
		id: kind,
		label: kind,
		root: {
			record: kind,
			guid: '',
			pieces: [{ geometry: 'sphere.cgf', material: `${kind}.mtl` }],
			skeleton: null,
			attachments: [],
			palette: [colour(180, 40, 40), colour(40, 60, 180), colour(220, 200, 60)],
			palette_decal: { texture: 'logo.tif', colors: [[255, 255, 255], [20, 20, 20], [200, 120, 0]] },
			hidden_zones: []
		},
		offset: [0, 205, 0],
		elevation: 8,
		rig: [
			{ name: 'key', pos: [-2, 1, 2], rot: [0, 30, -20], color: [1, 0.95, 0.9], intensity: 12, casts_shadows: true, ...lamp },
			{ name: 'fill', pos: [-2, -1, 0], rot: [0, 0, 20], color: [0.6, 0.7, 1], intensity: 5, casts_shadows: false, ...lamp }
		],
		aspect: 1,
		grid: [1, 1],
		clip: null,
		motions: [],
		look: null,
		notes: []
	};
}
