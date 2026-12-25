// HardSurface: Ship hulls and panels: a Primary MatLayer, packed like
// LayerBlend's below (palette included, but without the
// submaterial's Diffuse), with a Wear layer under it and a
// Secondary layer beside it. Rules from the game's own
// shader source:
// - Wear shows by WearBlendBase minus 0.95 x vertex alpha
//   (VERTCOLORS), through the primary layer's TexSlot8 mask.
//   Base 0, most materials, shows none: a new ship. Without
//   WEAR_LAYER the primary wears itself (`ownWearColours`).
// - Secondary: a height (its TexSlot8, raised by wear and
//   SecondaryLayerHeightBias) against the primary's flat 1;
//   the higher one shows. It takes no palette colours.
// - Stencil: flat colours on the primary layer only, under
//   the wear; as a sticker also its own F0 and gloss.
// - IRIDESCENCE: TexSlot10, read by the angle between view
//   and surface, tints the F0.
// - A layer's TexSlot6 specular map multiplies its F0 with
//   USE_SPECULAR_MAPS, else its average does.
// - Its TexSlot7 detail map (USE_DETAIL_MAPS) scales colour
//   and gloss by 1 + (2v - 1) x strength and adds its normal.
// - Material: vertex blue (VERTCOLORS) and TexSlot1 macro AO
//   on colour and F0, TexSlot3 macro normal whose gloss
//   multiplies the layers', both by MacroTiling.
// - Not drawn: stencils and macro maps on the second UV set
//   (UseUV2ForStencil, USE_UV2_FOR_MACRO_MAPS), which the
//   models do not carry. With more maps than samplers,
//   specular, detail and breakup maps go first.
// Paint primer, retroreflection, emission and parallax are
// not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { LayerInfo, SubMaterialInfo } from '../types';
import { type ResolvedLayer, resolveLayer } from './layers';
import { IBL_LINE, MAP_N_LINE, NORMAL_GLSL, SPECULAR_ONLY_IBL, patchChunk, withF0, swap } from './patch';
import { STENCIL_GLSL, loadStencil } from './stencil';
import { type Palette, type Room, valuesOf, slot, isNormal, hasGloss, color, ifRoom, WHITE, FLAT_GLOSS, grey } from './values';

/** A map's average brightness, linear, from its smallest mip. */
async function meanBrightness(lib: Library, file: string): Promise<number> {
	const tex = await lib.texture(file, 'color', 4);
	const mips = tex?.mipmaps as unknown as { data: Uint8Array }[] | undefined;
	const px = mips?.at(-1)?.data;
	if (!tex || !px) return 1;
	const c = new THREE.Color().setRGB(px[0] / 255, px[1] / 255, px[2] / 255, tex.colorSpace === THREE.SRGBColorSpace ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace);
	return (c.r + c.g + c.b) / 3;
}

/** What a HardSurface layer adds to `ResolvedLayer`. */
interface SurfaceLayer extends ResolvedLayer {
	/** Sampled specular map; without one its average is already in `f0`. */
	spec: THREE.Texture | null;
	specMean: number;
	/** R colour, G and A normal, B gloss, each neutral at 0.5. */
	detail: THREE.Texture | null;
	detailTiling: number;
	/** Strengths: x colour, y normal, z gloss. */
	detailAmount: THREE.Vector3;
}

async function surfaceLayer(lib: Library, s: SubMaterialInfo, l: LayerInfo, room: Room, palette?: Palette): Promise<SurfaceLayer> {
	// Without the submaterial: this shader never reads its Diffuse, which is
	// a near-black leftover on most hulls.
	const base = await resolveLayer(lib, l, palette);
	const { num } = valuesOf(base.sub);
	const specFile = base.sub ? slot(base.sub, 'TexSlot6')?.file : undefined;
	const sampled = s.features.includes('USE_SPECULAR_MAPS');
	const spec = sampled ? await ifRoom(lib, room, specFile) : null;
	// The average stands in for the map in the layer's own colours only.
	const specMean = specFile && !spec ? await meanBrightness(lib, specFile) : 1;
	if (sampled || !base.paletteF0) base.f0.multiplyScalar(specMean);
	const detailTiling = num('DetailTiling', 1);
	const detailFile = base.sub && s.features.includes('USE_DETAIL_MAPS') && detailTiling > 0 ? slot(base.sub, 'TexSlot7')?.file : undefined;
	return {
		...base,
		spec,
		specMean,
		detail: await ifRoom(lib, room, detailFile),
		detailTiling,
		detailAmount: new THREE.Vector3(num('DetailDiffuse', 0.5), num('DetailBump', 0.5), num('DetailGloss', 0.5))
	};
}

/** A layer's surface where it is worn (WearDiffuseColor x WearTint, WearSpecularColor, WearGlossiness x WearGloss). */
function ownWearColours(sub: SubMaterialInfo, l: LayerInfo, layer: SurfaceLayer): SurfaceLayer {
	const { num, rgb } = valuesOf(sub);
	return {
		...layer,
		color: (rgb('WearDiffuseColor') ?? grey(1)).multiply(color(l.wear_tint)),
		f0: (rgb('WearSpecularColor') ?? grey(0.04)).multiplyScalar(layer.specMean),
		gloss: Math.min(1, num('WearGlossiness', 0.1) * l.wear_gloss)
	};
}

/** Whether every texel has red equal to green: a one-channel map, decoded as grey. */
function isGrey(tex: THREE.Texture | null): boolean {
	const px = (tex?.mipmaps as unknown as { data: Uint8Array }[] | undefined)?.[0]?.data ?? (tex?.image as { data?: Uint8Array } | undefined)?.data;
	if (!px) return false;
	for (let i = 0; i < px.length; i += 4) if (px[i] !== px[i + 1]) return false;
	return true;
}

export async function hardSurface(lib: Library, s: SubMaterialInfo, palette?: Palette): Promise<THREE.Material> {
	const { has, num } = valuesOf(s);
	const layer = (name: string) => s.layers.find((l) => l.name === name);
	const primaryInfo = layer('Primary') ?? s.layers[0];
	const wearBase = num('WearBlendBase', 0);
	const wearInfo = has('WEAR_LAYER') && wearBase > 0 ? layer('Wear') : undefined;
	const secondInfo = has('SECONDARY_LAYER') ? layer('Secondary') : undefined;
	// Large maps on the second UV set, which the models do not carry.
	const ownUv = !has('USE_UV2_FOR_MACRO_MAPS');
	const aoFile = ownUv && has('MACRO_AO_MAP') ? slot(s, 'TexSlot1')?.file : undefined;
	const macroSlot = ownUv ? slot(s, 'TexSlot3') : undefined;
	const macroFile = macroSlot && isNormal(macroSlot.file) ? macroSlot.file : undefined;
	const gradientFile = has('IRIDESCENCE') ? slot(s, 'TexSlot10')?.file : undefined;

	// Of the 13 samplers there are (see `layerBlend`), what gives the surface
	// its look comes first; specular, detail and breakup maps share the rest.
	const reserved = [true, true, wearBase > 0, wearInfo, wearInfo, secondInfo, secondInfo, secondInfo, aoFile, macroFile, gradientFile, has('STENCIL_MAP')];
	const room: Room = { left: 13 - reserved.filter(Boolean).length };
	const large = Promise.all([
		aoFile ? lib.texture(aoFile, 'color') : null,
		macroFile ? lib.texture(macroFile, 'normal_gloss') : null,
		gradientFile ? lib.texture(gradientFile, 'color') : null
	]);
	// One after another: each takes from the room the one before it left.
	const primary = await surfaceLayer(lib, s, primaryInfo, room, palette);
	const ofPrimary = valuesOf(primary.sub);
	const stencil = await loadStencil(lib, s, palette, room);

	const maskFile = wearBase > 0 && primary.sub ? slot(primary.sub, 'TexSlot8')?.file : undefined;
	const mask = maskFile ? await lib.texture(maskFile, 'color') : null;
	const wearLayer = wearInfo && mask ? await surfaceLayer(lib, s, wearInfo, room, palette) : null;
	// Without a wear layer the primary wears itself: its own textures in the
	// layer's wear colours.
	const ownWear = mask && !has('WEAR_LAYER') && primary.sub ? ownWearColours(primary.sub, primaryInfo, primary) : null;
	const wear = wearLayer ?? ownWear;
	// Paint (2, 3) shows wear only past its primer, cloth (4) past a quarter.
	const model = ofPrimary.num('ShadingModel', 0);
	const wearStart = model === 2 || model === 3 ? 0.5 : model === 4 ? 0.25 : 0;

	// The second layer never takes palette colours.
	const second = secondInfo ? await surfaceLayer(lib, s, secondInfo, room) : null;
	const heightFile = second?.sub ? slot(second.sub, 'TexSlot8')?.file : undefined;
	const height = heightFile ? await lib.texture(heightFile, 'color') : null;

	const [ao, macro, gradient] = await large;

	const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
	Object.assign(m, { defaultAttributeValues: { scColor: [1, 1, 1, 1] } });
	m.map = primary.diff ?? WHITE;
	m.normalMap = primary.normalGloss ?? FLAT_GLOSS;
	const layers = [primary, wear, second].filter((l) => l !== null);
	if (layers.some((l) => l.model.x > 0)) {
		m.sheen = 1;
		m.sheenRoughness = 0.6;
	}
	if (layers.some((l) => l.model.y > 0)) {
		m.clearcoat = 1;
		m.clearcoatRoughness = 0.08;
	}
	if (s.alpha_test > 0) m.alphaTest = s.alpha_test;
	if (s.opacity < 1) {
		m.transparent = true;
		m.opacity = s.opacity;
	}

	const defines = [
		primary.spec ? 'SC_SPEC0' : '',
		primary.detail ? 'SC_DETAIL0' : '',
		wear ? 'SC_WEAR' : '',
		ownWear ? 'SC_OWN_WEAR' : '',
		wearLayer?.spec ? 'SC_SPEC1' : '',
		wearLayer?.detail ? 'SC_DETAIL1' : '',
		second ? 'SC_SECOND' : '',
		second?.spec ? 'SC_SPEC2' : '',
		second?.detail ? 'SC_DETAIL2' : '',
		num('WearMasksSecondaryLayer', 0) > 0 ? 'SC_WEAR_MASKS_SECOND' : '',
		...(stencil?.defines ?? []),
		gradient ? 'SC_IRIDESCENCE' : '',
		has('VERTCOLORS') ? 'SC_VERTEX_WEAR' : '',
		ao ? 'SC_AO' : '',
		macro ? 'SC_MACRO' : '',
		macro && macroFile && hasGloss(macroFile) ? 'SC_MACRO_GLOSS' : ''
	].filter(Boolean);
	// Here, not below: that runs again for every kind of light.
	const blendsByHeight = height && !isGrey(height) ? 1 : 0;
	m.customProgramCacheKey = () => `hardSurface-${defines.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, {
			...Object.fromEntries(
				[primary, wear, second].flatMap((l, i) => l === null ? [] : [
					[`uColor${i}`, { value: l.color }],
					[`uF0${i}`, { value: l.f0 }],
					[`uGloss${i}`, { value: l.gloss }],
					[`uTile${i}`, { value: l.tiling }],
					[`uModel${i}`, { value: l.model }],
					[`uSpec${i}`, { value: l.spec }],
					[`uDetail${i}`, { value: l.detail }],
					[`uDetailTile${i}`, { value: l.detailTiling }],
					[`uDetailAmount${i}`, { value: l.detailAmount }]
				])
			),
			...stencil?.uniforms,
			uWearDiff: { value: wear?.diff ?? WHITE },
			uWearNG: { value: wear?.normalGloss ?? FLAT_GLOSS },
			uSecondDiff: { value: second?.diff ?? WHITE },
			uSecondNG: { value: second?.normalGloss ?? FLAT_GLOSS },
			uSecondHeight: { value: height ?? WHITE },
			// Height bias, softness of the primary and the second layer, whether
			// the height map holds a spread in green.
			uSecond: {
				value: new THREE.Vector4(
					num('SecondaryLayerHeightBias', 0),
					ofPrimary.num('WearDirtBlendFalloff', 0.5),
					valuesOf(second?.sub).num('WearDirtBlendFalloff', 0.5),
					blendsByHeight
				)
			},
			uIridescence: { value: gradient },
			// Frequency along U and V, strength.
			uIridescent: { value: new THREE.Vector3(num('IridescenceThicknessU', 1), num('IridescenceThicknessV', 1), num('IridescenceStrength', 1)) },
			uWearMask: { value: mask },
			// Amount, softness, start.
			uWear: { value: new THREE.Vector3(wearBase, ofPrimary.num('WearDirtBlendFalloff', 0.5), wearStart) },
			uMacroAO: { value: ao },
			uMacroNG: { value: macro },
			uMacroTile: { value: num('MacroTiling', 1) || 1 }
		});
		shader.vertexShader = swap(
			shader.vertexShader,
			['#include <common>', '#include <common>\nattribute vec4 scColor;\n// Alpha: guards from wear. Blue: ambient occlusion.\nvarying vec2 vScVertex;'],
			['#include <uv_vertex>', '#include <uv_vertex>\nvScVertex = scColor.ab;']
		);
		const layerUniforms = (i: number) => `uniform vec3 uColor${i}, uF0${i}, uDetailAmount${i};
uniform float uGloss${i}, uTile${i}, uDetailTile${i};
uniform vec2 uModel${i};
#ifdef SC_SPEC${i}
uniform sampler2D uSpec${i};
#endif
#ifdef SC_DETAIL${i}
uniform sampler2D uDetail${i};
#endif`;
		/** One layer's values into the `SurfaceValues` called `v`. */
		const readLayer = (i: number, v: string, diff: string, ng: string) => `vec2 uv${i} = vMapUv * uTile${i};
vec4 diff${i} = texture2D( ${diff}, uv${i} );
vec4 ng${i} = texture2D( ${ng}, uv${i} );
SurfaceValues ${v} = SurfaceValues( diff${i}.rgb * uColor${i}, uF0${i}, ng${i}.b * uGloss${i}, ng${i}.rg * 2.0 - 1.0, uModel${i} );
#ifdef SC_SPEC${i}
${v}.f0 *= texture2D( uSpec${i}, uv${i} ).rgb;
#endif
#ifdef SC_DETAIL${i}
addDetail( ${v}, texture2D( uDetail${i}, uv${i} * uDetailTile${i} ), uDetailAmount${i} );
#endif`;
		shader.fragmentShader = swap(
			shader.fragmentShader,
			['#include <common>', `#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}${layerUniforms(0)}
#ifdef SC_WEAR
${layerUniforms(1)}
#ifndef SC_OWN_WEAR
uniform sampler2D uWearDiff, uWearNG;
#endif
uniform sampler2D uWearMask;
// The game's CalcBlendAlpha: how much of the wear layer shows where the
// primary layer's mask is \`mask\`, for a wear \`amount\`.
float wearAlpha( float mask, float amount, float softness ) {
	float slope = clamp( 2.0 * amount, 0.0, 1.0 );
	float m = mask * ( 1.0 - 1.0 / 255.0 - 0.001 ) + 1.0 / 255.0 + 0.001;
	float inAlpha = clamp( mix( m / max( slope, 1.0 / 255.0 ), m * slope + 1.0 - slope, softness ), 0.0, 1.0 );
	float outAlpha = 1.0 + ( mask * mask - 1.0 ) * clamp( 2.0 * amount - 1.0, 0.0, 1.0 );
	return 1.0 - inAlpha * outAlpha;
}
#endif
#ifdef SC_SECOND
${layerUniforms(2)}
uniform sampler2D uSecondDiff, uSecondNG, uSecondHeight;
uniform vec4 uSecond;
// How far a height range, middle and half width, reaches above \`level\`.
float weightAbove( vec2 range, float level ) {
	float beyond = max( range.x + range.y - max( range.x - range.y, level ), 0.0 );
	return beyond * clamp( beyond / ( 2.0 * range.y ), 0.0, 1.0 );
}
#endif
#ifdef SC_IRIDESCENCE
uniform sampler2D uIridescence;
uniform vec3 uIridescent;
#endif${STENCIL_GLSL}
#ifdef SC_AO
uniform sampler2D uMacroAO;
#endif
#ifdef SC_MACRO
uniform sampler2D uMacroNG;
#endif
uniform float uMacroTile;
varying vec2 vScVertex;
uniform vec3 uWear;
struct SurfaceValues {
	vec3 color;
	vec3 f0;
	float gloss;
	vec2 normal;
	vec2 model;
};
SurfaceValues surf;
vec2 macroNormal;
${NORMAL_GLSL}
void addDetail( inout SurfaceValues v, vec4 texel, vec3 amount ) {
	vec4 d = texel * 2.0 - 1.0;
	v.color = clamp( v.color * ( 1.0 + d.r * amount.x ), 0.0, 1.0 );
	v.gloss = clamp( v.gloss * ( 1.0 + d.b * amount.z ), 0.0, 1.0 );
	v.normal = addNormal( unitNormal( v.normal ), unitNormal( d.ga * amount.y ) ).xy;
}`],
			['#include <map_fragment>', `${readLayer(0, 'first', 'map', 'normalMap')}
surf = first;
#ifdef USE_ALPHATEST
diffuseColor.a *= diff0.a;
#endif
float wearAmount = uWear.x;
#ifdef SC_VERTEX_WEAR
wearAmount -= vScVertex.x * 0.95;
#endif
wearAmount = clamp( wearAmount, 0.0, 1.0 );
float worn = 0.0;
#ifdef SC_STENCIL
StencilValues stencil = readStencil( vMapUv, wearAmount );
surf.color = surf.color * ( 1.0 - stencil.alpha ) + stencil.color;
#ifdef SC_STICKER
surf.f0 = surf.f0 * ( 1.0 - stencil.alpha ) + stencil.f0;
surf.gloss = surf.gloss * ( 1.0 - stencil.alpha ) + stencil.gloss;
#endif
#endif
#ifdef SC_WEAR
worn = wearAlpha( texture2D( uWearMask, uv0 ).r, wearAmount, uWear.y );
worn = clamp( ( worn - uWear.z ) / ( 1.0 - uWear.z ), 0.0, 1.0 );
#ifdef SC_OWN_WEAR
SurfaceValues under = SurfaceValues( diff0.rgb * uColor1, uF01, ng0.b * uGloss1, ng0.rg * 2.0 - 1.0, uModel1 );
#ifdef SC_SPEC0
under.f0 *= texture2D( uSpec0, uv0 ).rgb;
#endif
#ifdef SC_DETAIL0
addDetail( under, texture2D( uDetail0, uv0 * uDetailTile0 ), uDetailAmount0 );
#endif
#else
${readLayer(1, 'under', 'uWearDiff', 'uWearNG')}
#endif
surf.color = mix( surf.color, under.color, worn );
surf.f0 = mix( surf.f0, under.f0, worn );
surf.gloss = mix( surf.gloss, under.gloss, worn );
surf.normal = mix( surf.normal, under.normal, worn );
surf.model = mix( surf.model, under.model, worn );
#endif
#ifdef SC_SECOND
{
	${readLayer(2, 'over', 'uSecondDiff', 'uSecondNG')}
	float raise = wearAmount + uSecond.x;
	#ifdef SC_WEAR_MASKS_SECOND
	raise *= worn;
	#endif
	// Each layer is a height with a spread; the higher one shows.
	vec2 high = texture2D( uSecondHeight, uv2 ).rg;
	float spread = min( high.g * 0.5 * uSecond.w + 0.25 * uSecond.z, min( high.r, 1.0 - high.r ) );
	vec2 firstRange = vec2( 1.0, max( 0.25 * uSecond.y, 0.001 ) );
	vec2 overRange = vec2( high.r + raise, max( spread, 0.001 ) );
	float level = max( firstRange.x - firstRange.y, overRange.x - overRange.y );
	float overWeight = weightAbove( overRange, level );
	float shown = overWeight / max( overWeight + weightAbove( firstRange, level ), 1e-6 );
	surf.color = mix( surf.color, over.color, shown );
	surf.f0 = mix( surf.f0, over.f0, shown );
	surf.gloss = mix( surf.gloss, over.gloss, shown );
	surf.normal = mix( surf.normal, over.normal, shown );
	surf.model = mix( surf.model, over.model, shown );
}
#endif
#ifdef SC_VERTEX_WEAR
surf.color *= vScVertex.y;
surf.f0 *= vScVertex.y;
#endif
#ifdef SC_AO
vec3 macroAO = texture2D( uMacroAO, vMapUv * uMacroTile ).rgb;
surf.color *= macroAO;
surf.f0 *= macroAO;
#endif
macroNormal = vec2( 0.0 );
#ifdef SC_MACRO
vec3 macroNG = texture2D( uMacroNG, vMapUv * uMacroTile ).rgb;
macroNormal = macroNG.rg * 2.0 - 1.0;
#ifdef SC_MACRO_GLOSS
surf.gloss *= macroNG.b;
#endif
#endif
diffuseColor.rgb *= surf.color;`],
			['#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - surf.gloss;'],
			[IBL_LINE, SPECULAR_ONLY_IBL]
		);
		shader.fragmentShader = patchChunk(
			shader.fragmentShader,
			'normal_fragment_maps',
			MAP_N_LINE,
			'vec3 mapN = addNormal( unitNormal( macroNormal ), unitNormal( surf.normal ) );',
			`#ifdef SC_IRIDESCENCE
{
	// The reflection's colour runs along the gradient with the angle between
	// view and surface; 0.25 in the picture changes nothing.
	vec3 toEye = normalize( vViewPosition );
	vec2 eye = vec2( dot( normalize( tbn[ 0 ] ), toEye ), dot( normalize( tbn[ 1 ] ), toEye ) );
	vec2 at = abs( 1.0 - abs( eye - mapN.xy ) ) * uIridescent.xy;
	vec2 edge = 0.5 / vec2( textureSize( uIridescence, 0 ) );
	vec3 tint = ( textureLod( uIridescence, clamp( at, edge, 1.0 - edge ), 0.0 ).rgb - 0.25 ) * uIridescent.z * 3.0 + 1.0;
	surf.f0 = clamp( surf.f0 * tint, 0.0, 1.0 );
}
#endif`
		);
		shader.fragmentShader = withF0(
			shader.fragmentShader,
			'surf.f0 * ( 1.0 - surf.model.x )',
			`#ifdef USE_SHEEN
material.sheenColor = surf.model.x * sqrt( surf.color ) * 0.5;
#endif
#ifdef USE_CLEARCOAT
material.clearcoat = surf.model.y;
#endif`
		);
	};
	return m;
}
