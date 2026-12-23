// LayerBlend_V2: Up to four MatLayers BaseLayer1-4 (each a `Layer` .mtl with
// TexSlot1 diffuse, TexSlot2 ddna). The rules below follow
// the game's own G-buffer shader (read from the local Vulkan
// shader cache; only the rules are kept here):
// - TexSlot12 blend map (sampled as sRGB, as the texture's
//   engine flag asks), in priority order: layer 1 by R,
//   layer 2 by G of the rest, layer 3 by B of what is left,
//   the last layer fills the remainder.
// - Per layer (the game's layer packer): colour = layer
//   Diffuse x submaterial Diffuse x texture; F0 = layer
//   Specular; gloss = Shininess / 255 x GlossMult x texture
//   gloss (the submaterial's Specular and Shininess play no
//   part); tiling = UVTiling x the layer's LayerTiling.
// - The layer's TintMode says what is tinted: 1 the colour,
//   2 the F0, 0 both. TintColor multiplies the colour; on
//   F0 it applies as is to cloth, as hue only to metals and
//   not at all otherwise. PaletteTint 1-3 takes the tint
//   palette's entry A-C, multiplying the colour and
//   replacing the F0 by the same split; the entry's
//   glossiness always multiplies the layer gloss.
// - TexSlot13 HueAoLum map: .z scales colour and F0 by
//   0.8-1.2, .x hue-shifts them through the engine's hue LUT,
//   .y is ambient occlusion on both.
// - Layer ShadingModel 4 (fabrics) is drawn as sheen instead
//   of specular, 1 and 3 (`_clearcoat` layers) with a clear
//   coat: stand-ins for the game's deferred lighting models.
// TexSlot3 macro normal, whose gloss multiplies the blended
// layers' gloss; layer textures tiled by the layer's
// UVTiling. With the DECALS feature, TexSlot9 is a decal
// sheet placed by the vertex colour (24 bits -> two 12-bit
// coordinates, StarBreaker addon's layer_blend_decals);
// DiffuseDecalGloss / DiffuseDecalSpec are the decal's own
// surface. Wear layers are not drawn (a new item has no
// wear, and the game then draws the base layers only);
// HEIGHT_MAP, vertex AO and the detail maps are not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { SubMaterialInfo } from '../types';
import { resolveLayer } from './layers';
import { IBL_LINE, MAP_N_LINE, SPECULAR_ONLY_IBL, patchChunk, withF0, swap } from './patch';
import { type Palette, valuesOf, slot, isNormal, hasGloss, WHITE, FLAT_GLOSS, grey } from './values';

export async function layerBlend(lib: Library, s: SubMaterialInfo, palette?: Palette): Promise<THREE.Material> {
	// Layers sit in the slot their name gives (BaseLayer1-4); a slot no layer
	// names holds the packer's empty layer, matte white (the Horizon helmet's
	// parts material names two; its blend-map black, slot 4, is white in game).
	const named = [1, 2, 3, 4].map((n) => s.layers.find((l) => l.name === `BaseLayer${n}`));
	if (!named.some(Boolean)) named[0] = s.layers[0];
	const neutral = await resolveLayer(lib, undefined, palette);
	const { has, num, rgb } = valuesOf(s);
	const blendSlot = has('BLEND_MAP') ? slot(s, 'TexSlot12') : undefined;
	const decalSlot =
		has('DECALS') && !has('WEAR_DIRT_AO_VERTEX') ? slot(s, 'TexSlot9') : undefined;
	const macroSlot = [slot(s, 'TexSlot3'), slot(s, 'TexSlot2')].find((t) => t && isNormal(t.file));
	const macroGloss = macroSlot?.slot === 'TexSlot3' && hasGloss(macroSlot.file);
	const halSlot = slot(s, 'TexSlot13');
	const [layers, blend, decal, macro, hal, hueLut] = await Promise.all([
		Promise.all(named.map((l) => (l ? resolveLayer(lib, l, palette, s) : undefined))),
		blendSlot ? lib.texture(blendSlot.file, 'color') : null,
		decalSlot ? lib.texture(decalSlot.file, 'color', undefined, true) : null,
		// Packed with its gloss, which spares a sampler; a `_ddn` map has none.
		macroSlot ? lib.texture(macroSlot.file, 'normal_gloss') : null,
		halSlot ? lib.texture(halSlot.file, 'color') : null,
		halSlot ? lib.hueLut() : null
	]);
	// Shader slots: the base drawn where the blend map is black (layer 4),
	// then the layers its R, G, B channels mix in (layers 1, 2, 3). Without a
	// blend map, layer 1 covers everything.
	const base = (blend ? layers[3] : (layers[0] ?? layers.find(Boolean))) ?? neutral;
	const byChannel = blend ? [0, 1, 2].map((i) => layers[i] ?? neutral) : [neutral, neutral, neutral];
	const slot4 = [base, ...byChannel];
	const pad = (i: number) => slot4[i];

	const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
	// Layer 1 rides on three's own samplers (map, normalMap); they also turn
	// on the UV varying and the tangent-space normal path. WebView2 allows 16
	// samplers per shader; three takes three (environment, its DFG table, one
	// shadow map), which leaves 13: 8 for the layers, the blend map, and the
	// optional decal sheet, macro normal, HueAoLum map and hue LUT.
	m.map = base.diff ?? WHITE;
	m.normalMap = base.normalGloss ?? FLAT_GLOSS;
	if (slot4.some((l) => l.model.x > 0)) {
		m.sheen = 1;
		m.sheenRoughness = 0.6;
	}
	if (slot4.some((l) => l.model.y > 0)) {
		m.clearcoat = 1;
		m.clearcoatRoughness = 0.08;
	}
	// Optional samplers are declared only where used; each variant needs its
	// own program cache key (three keys programs by this function's text).
	const variant = [blend ? 'SC_BLEND_MAP' : '', hal && hueLut ? 'SC_HAL' : '', decal ? 'SC_DECAL' : '', macro ? 'SC_MACRO' : '', macro && macroGloss ? 'SC_MACRO_GLOSS' : ''].filter(Boolean);
	const defines = variant.map((d) => `#define ${d}\n`).join('');
	m.customProgramCacheKey = () => `layerBlend-${variant.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, {
			uHal: { value: hal },
			uHueLut: { value: hueLut },
			uL1Diff: { value: pad(1).diff ?? WHITE },
			uL2Diff: { value: pad(2).diff ?? WHITE },
			uL3Diff: { value: pad(3).diff ?? WHITE },
			uL1NG: { value: pad(1).normalGloss ?? FLAT_GLOSS },
			uL2NG: { value: pad(2).normalGloss ?? FLAT_GLOSS },
			uL3NG: { value: pad(3).normalGloss ?? FLAT_GLOSS },
			uBlend: { value: blend },
			uBlendTile: { value: num('BlendMapTiling', 1) || 1 },
			// Per-layer values as separate uniforms (no uniform arrays).
			...Object.fromEntries(
				[0, 1, 2, 3].flatMap((i) => [
					[`uColor${i}`, { value: pad(i).color }],
					[`uF0${i}`, { value: pad(i).f0 }],
					[`uGloss${i}`, { value: pad(i).gloss }],
					[`uTile${i}`, { value: pad(i).tiling }],
					[`uModel${i}`, { value: pad(i).model }]
				])
			),
			uMacroNrm: { value: macro },
			uDecal: { value: decal },
			uDecalGloss: { value: num('DiffuseDecalGloss', 10) / 255 },
			uDecalSpec: { value: rgb('DiffuseDecalSpec') ?? grey(0.04) }
		});
		// Decal coordinates ride in the vertex colour: decode per vertex so the
		// interpolated pair maps the sheet across the triangle.
		shader.vertexShader = swap(
			shader.vertexShader,
			['#include <common>', `#include <common>
attribute vec4 scColor;
varying vec2 vDecalUv;`],
			['#include <uv_vertex>', `#include <uv_vertex>
vec3 dc = floor( scColor.rgb * 255.0 + 0.5 );
float dPacked = dc.r * 65536.0 + dc.g * 256.0 + dc.b;
float dU = floor( dPacked / 4096.0 );
vDecalUv = vec2( dU, dPacked - dU * 4096.0 ) / 4095.0 * 4.0 - 0.5;`]
		);
		shader.fragmentShader = swap(
			shader.fragmentShader,
			['#include <common>', `#include <common>
${defines}#ifdef SC_BLEND_MAP
uniform sampler2D uL1Diff, uL2Diff, uL3Diff, uL1NG, uL2NG, uL3NG, uBlend;
#endif
#ifdef SC_DECAL
uniform sampler2D uDecal;
#endif
#ifdef SC_MACRO
uniform sampler2D uMacroNrm;
vec3 macroNG;
#endif
uniform vec3 uDecalSpec;
uniform vec3 uColor0, uColor1, uColor2, uColor3, uF00, uF01, uF02, uF03;
uniform float uGloss0, uGloss1, uGloss2, uGloss3;
uniform float uTile0, uTile1, uTile2, uTile3;
uniform vec2 uModel0, uModel1, uModel2, uModel3;
uniform float uBlendTile, uDecalGloss;
#ifdef SC_HAL
uniform sampler2D uHal;
uniform highp sampler3D uHueLut;
// The LUT holds two 8^3 colour cubes stacked in depth: positive shifts in
// the first half, negative in the second; |shift| blends towards it.
vec3 hueShift( vec3 c, float shift ) {
	vec3 uvw = c * 0.875 + 0.0625;
	uvw.z = 0.5 * ( uvw.z + step( shift, -1e-6 ) );
	return mix( c, texture( uHueLut, uvw ).rgb, abs( shift ) );
}
#endif
varying vec2 vDecalUv;
vec3 layerF0;
float layerGloss;
vec2 layerNormal;
vec2 layerModel;
float decalA;
vec3 blendLayer( vec3 c, float w, vec4 diff, vec4 ng, vec3 color, vec3 f0, float gloss, vec2 model ) {
	layerGloss = mix( layerGloss, ng.b * gloss, w );
	layerModel = mix( layerModel, model, w );
	layerF0 = mix( layerF0, f0, w );
	layerNormal = mix( layerNormal, ng.rg, w );
	return mix( c, diff.rgb * color, w );
}`],
			['#include <map_fragment>', `vec2 uv0 = vMapUv * uTile0;
vec4 ng0 = texture2D( normalMap, uv0 );
vec3 layerColor = texture2D( map, uv0 ).rgb * uColor0;
layerGloss = ng0.b * uGloss0;
layerF0 = uF00;
layerNormal = ng0.rg;
layerModel = uModel0;
#ifdef SC_BLEND_MAP
vec3 bw = texture2D( uBlend, vMapUv * uBlendTile ).rgb;
vec2 uv1 = vMapUv * uTile1;
vec2 uv2 = vMapUv * uTile2;
vec2 uv3 = vMapUv * uTile3;
// Nested from the base up, so R outranks G outranks B: weights R,
// G(1-R), B(1-R)(1-G) and (1-R)(1-G)(1-B) for the base.
layerColor = blendLayer( layerColor, bw.b, texture2D( uL3Diff, uv3 ), texture2D( uL3NG, uv3 ), uColor3, uF03, uGloss3, uModel3 );
layerColor = blendLayer( layerColor, bw.g, texture2D( uL2Diff, uv2 ), texture2D( uL2NG, uv2 ), uColor2, uF02, uGloss2, uModel2 );
layerColor = blendLayer( layerColor, bw.r, texture2D( uL1Diff, uv1 ), texture2D( uL1NG, uv1 ), uColor1, uF01, uGloss1, uModel1 );
#endif
#ifdef SC_HAL
vec3 hal = texture2D( uHal, vMapUv ).rgb;
float halLum = hal.z * 0.4 + 0.8;
float halShift = clamp( ( hal.x - 0.5 ) * 2.0, -1.0, 1.0 );
layerColor = hueShift( clamp( layerColor * halLum, 0.0, 1.0 ), halShift ) * hal.y;
layerF0 = hueShift( clamp( layerF0 * halLum, 0.0, 1.0 ), halShift ) * hal.y;
#endif
#ifdef SC_MACRO
macroNG = texture2D( uMacroNrm, vMapUv ).rgb;
#endif
#ifdef SC_MACRO_GLOSS
layerGloss *= macroNG.b;
#endif
diffuseColor.rgb *= layerColor;
decalA = 0.0;
#ifdef SC_DECAL
float inDiffuse = step( 2.0, vDecalUv.x ) * ( 1.0 - step( 3.0, vDecalUv.x ) );
float inStencil = step( 2.0, vDecalUv.y ) * ( 1.0 - step( 3.0, vDecalUv.y ) );
vec4 decalTex = texture2D( uDecal, vec2( vDecalUv.x - 2.0, vDecalUv.y ) );
decalA = decalTex.a * inDiffuse * ( 1.0 - inStencil );
diffuseColor.rgb = mix( diffuseColor.rgb, decalTex.rgb, decalA );
#endif`],
			['#include <roughnessmap_fragment>', `float roughnessFactor = mix( 1.0 - layerGloss, 1.0 - uDecalGloss, decalA );`],
			[IBL_LINE, SPECULAR_ONLY_IBL]
		);
		shader.fragmentShader = patchChunk(
			shader.fragmentShader,
			'normal_fragment_maps',
			MAP_N_LINE,
			`vec2 nxy = layerNormal * 2.0 - 1.0;
vec3 nLayer = vec3( nxy, sqrt( max( 1.0 - dot( nxy, nxy ), 0.0 ) ) );
#ifdef SC_MACRO
vec2 mxy = macroNG.rg * 2.0 - 1.0;
vec3 nMacro = vec3( mxy, sqrt( max( 1.0 - dot( mxy, mxy ), 0.0 ) ) );
vec3 mapN = normalize( vec3( nMacro.xy + nLayer.xy, nMacro.z * nLayer.z ) );
#else
vec3 mapN = nLayer;
#endif`
		);
		shader.fragmentShader = withF0(
			shader.fragmentShader,
			'mix( layerF0, uDecalSpec, decalA ) * ( 1.0 - layerModel.x * ( 1.0 - decalA ) )',
			// Cloth trades the specular lobe for a soft sheen of its own colour.
			`#ifdef USE_SHEEN
material.sheenColor = layerModel.x * ( 1.0 - decalA ) * sqrt( layerColor ) * 0.5;
#endif
#ifdef USE_CLEARCOAT
material.clearcoat = layerModel.y * ( 1.0 - decalA );
#endif`
		);
	};
	return m;
}
