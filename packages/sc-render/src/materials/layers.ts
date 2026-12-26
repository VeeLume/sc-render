// A `Layer` material as LayerBlend and HardSurface stack it, by the rules of the
// game's layer packer.
import * as THREE from 'three';
import type { Library } from '../library';
import type { LayerInfo, SubMaterialInfo } from '../types';
import { type Palette, valuesOf, slot, color, srgb } from './values';

export interface ResolvedLayer {
	diff: THREE.Texture | null;
	/** Normal X, Y in R, G; gloss in B (`normal_gloss`). */
	normalGloss: THREE.Texture | null;
	color: THREE.Color;
	f0: THREE.Color;
	/** 0..1, times the texture gloss. */
	gloss: number;
	tiling: number;
	/** Lighting-model weights: x cloth (ShadingModel 4), y clear coat (1, 3). */
	model: THREE.Vector2;
	/** The layer's own material, or the game's default layer; missing for an empty slot. */
	sub?: SubMaterialInfo;
	/** The palette replaced `f0`, so the layer's specular map plays no part. */
	paletteF0?: boolean;
}

/**
 * The game's G-buffer flags ShadingModel 4 layers for its cloth lighting and
 * 1 / 3 for a second lighting model that the `_clearcoat` layers use; drawn
 * here as three's sheen and clear coat (approximations: the game's deferred
 * lighting for them has not been read).
 */
function shadingModel(sub: SubMaterialInfo): THREE.Vector2 {
	const sm = valuesOf(sub).num('ShadingModel', 0);
	return new THREE.Vector2(sm === 4 ? 1 : 0, sm === 1 || sm === 3 ? 1 : 0);
}

/**
 * What the MatLayer TintColor and a palette entry tint, by the layer's
 * `TintMode`: 1 the colour, 2 the specular, 0 both (the game's layer
 * packer; the same split sets the shader's palette flags 4 and 8).
 */
function tintTargets(sub: SubMaterialInfo): { color: boolean; spec: boolean } {
	const mode = valuesOf(sub).num('TintMode', 0);
	return { color: mode !== 2, spec: mode !== 1 };
}

/**
 * The TintColor's effect on a specular-tinted layer: cloth (ShadingModel 4)
 * takes it as is; a metal (specular above 0.25) takes only its hue, scaled
 * to a brightest channel of 1; anything else is left untinted.
 */
function specTint(sub: SubMaterialInfo, tint: THREE.Color): THREE.Color {
	if (shadingModel(sub).x > 0) return tint.clone();
	const peak = Math.max(tint.r, tint.g, tint.b);
	if (Math.max(...sub.specular) > 0.25 && peak > 0) return tint.clone().multiplyScalar(1 / peak);
	return new THREE.Color(1, 1, 1);
}

/** `EngineAssets/TextureMsg/ReplaceMeRelease.dds`: every pixel is this grey. */
const REPLACE_ME = srgb([101, 101, 101]).r;

/**
 * What the game draws for a layer it cannot find: its material manager starts
 * every layer from this one, and an empty path or a missing file leaves it so.
 * White on a flat grey texture, kept here as the colour. Tinted like any other
 * layer, by the palette too.
 */
const DEFAULT_LAYER: SubMaterialInfo = {
	name: '',
	shader: 'Layer',
	features: [],
	diffuse: [REPLACE_ME, REPLACE_ME, REPLACE_ME],
	specular: [0, 0, 0],
	emissive: [0, 0, 0],
	linked_glow: 0,
	opacity: 1,
	shininess: 0,
	alpha_test: 0,
	textures: [],
	layers: [],
	params: []
};

/** `parent`: the LayerBlend submaterial, whose Diffuse multiplies every layer's. */
export async function resolveLayer(lib: Library, l: LayerInfo | undefined, palette?: Palette, parent?: SubMaterialInfo): Promise<ResolvedLayer> {
	// An empty slot, as the game's packer fills it: white, no specular, no gloss.
	const fallback: ResolvedLayer = {
		diff: null,
		normalGloss: null,
		color: new THREE.Color(1, 1, 1),
		f0: new THREE.Color(0, 0, 0),
		gloss: 0,
		tiling: 1,
		model: new THREE.Vector2()
	};
	if (!l) return fallback;
	const mtl = l.path ? await lib.material(l.path) : null;
	// Most layer files are one material without a name, whatever the layer calls it.
	const sub = mtl?.submaterials.find((s) => s.name === l.submaterial) ?? mtl?.submaterials[0] ?? DEFAULT_LAYER;
	const diffSlot = slot(sub, 'TexSlot1');
	const nrmSlot = slot(sub, 'TexSlot2');
	const entry = l.palette_tint >= 1 && l.palette_tint <= 3 ? palette?.entries[l.palette_tint - 1] : undefined;
	const tints = tintTargets(sub);
	const tint = color(l.tint);
	const layerColor = color(sub.diffuse);
	if (parent) layerColor.multiply(color(parent.diffuse));
	if (tints.color) layerColor.multiply(tint);
	if (entry && tints.color) layerColor.multiply(srgb(entry.tint));
	const f0 = color(sub.specular);
	if (tints.spec) f0.multiply(specTint(sub, tint));
	const layerTiling = valuesOf(sub).num('LayerTiling', 1) || 1;
	const [diff, normalGloss] = await Promise.all([
		diffSlot ? lib.texture(diffSlot.file, 'color') : null,
		nrmSlot ? lib.texture(nrmSlot.file, 'normal_gloss') : null
	]);
	return {
		diff,
		normalGloss,
		color: layerColor,
		f0: entry && tints.spec ? srgb(entry.spec) : f0,
		gloss: Math.min(1, (sub.shininess / 255) * l.gloss_mult) * (entry ? entry.gloss / 255 : 1),
		tiling: (l.uv_tiling || 1) * layerTiling,
		model: shadingModel(sub),
		sub,
		paletteF0: !!entry && tints.spec
	};
}
