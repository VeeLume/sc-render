// MeshDecal: Drawn over the surface it lies on, casting no shadow, unless
// DISABLE_ALPHA_BLEND. Colour sheet: TexSlot1 colour and
// coverage, TexSlot2 specular, TexSlot3 ddna. Coverage x
// vertex alpha (VERTCOLORS) is shaped as (coverage x
// DecalAlphaMultiplier) ^ DecalFalloff, alpha-tested, then
// scaled by Opacity. DecalDiffuseOpacity scales the colour
// alone: below 1 the decal is mostly relief and shine
// (`reliefBlending`). Alpha above AlphaGlowCutoff is glow.
// - Stencil (STENCIL_MAP): alone or over the sheet, see
//   `readStencil`; `$TintPaletteDecal` is the palette's logo
//   in the palette's logo colours.
// - Relief only (parallax, none of TexSlot5-8): TexSlot1 is a
//   light grey relief sheet that multiplies the surface below.
// - Not drawn: `$RenderToTexture` (the game's live UI) and
//   decals without a picture.
// Tint modes, wear of the sheet and parallax are not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { SubMaterialInfo } from '../types';
import { liftOff, overlay, reliefBlending, withRelief } from './overlay';
import { IBL_LINE, SHAPED_ALPHA_GLSL, SPECULAR_ONLY_IBL, withF0, swap } from './patch';
import { STENCIL_GLSL, loadStencil } from './stencil';
import { type Palette, valuesOf, slot, isNormal, hasGloss, color } from './values';

/** `null` when the picture is one we do not have (see the file's header). */
export async function meshDecal(lib: Library, s: SubMaterialInfo, palette?: Palette): Promise<THREE.Material | null> {
	const { has, num, file } = valuesOf(s);

	const sheetFile = file('TexSlot1');
	const sheet = sheetFile ? await lib.texture(sheetFile, 'color') : null;
	const stencil = await loadStencil(lib, s, palette, { left: 2 });
	const map = sheet ?? stencil?.map;
	if (!map) return null;

	const vertexColour = has('VERTCOLORS');
	const relief =
		!!sheet &&
		has('PARALLAX_OCCLUSION_MAPPING') &&
		!has('STENCIL_MAP') &&
		!['TexSlot5', 'TexSlot6', 'TexSlot7', 'TexSlot8'].some((n) => slot(s, n));
	const blended = !has('DISABLE_ALPHA_BLEND');
	const defines = [sheet ? 'SC_SHEET' : '', ...(stencil?.defines ?? []), vertexColour ? 'SC_VERTEX_COLOUR' : '', blended ? 'SC_BLEND' : '', relief ? 'SC_RELIEF' : ''].filter(Boolean);

	const uniforms = {
		uOpacity: { value: s.opacity },
		uAlphaRef: { value: s.alpha_test },
		uFalloff: { value: num('DecalFalloff', 1) },
		uAlphaMul: { value: num('DecalAlphaMultiplier', 1) },
		uGlowCutoff: { value: num('AlphaGlowCutoff', 0) },
		uColourOpacity: { value: num('DecalDiffuseOpacity', 1) },
		uDecalWear: { value: sheet ? num('WearBlendBase', 0) : 0 },
		...stencil?.uniforms
	};
	/** Sets the decal's colour and opacity; the same for both materials below. */
	const patch = (shader: THREE.WebGLProgramParametersWithUniforms) => {
		Object.assign(shader.uniforms, uniforms);
		shader.vertexShader = swap(
			shader.vertexShader,
			['#include <common>', '#include <common>\nattribute vec4 scColor;\nvarying vec4 vScColor;'],
			['#include <uv_vertex>', '#include <uv_vertex>\nvScColor = scColor;']
		);
		shader.fragmentShader = swap(
			shader.fragmentShader,
			['#include <common>', `#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}uniform float uOpacity, uAlphaRef, uFalloff, uAlphaMul, uGlowCutoff, uColourOpacity, uDecalWear;
varying vec4 vScColor;${SHAPED_ALPHA_GLSL}${STENCIL_GLSL}`],
			['#include <map_fragment>', `float decalAlpha = 0.0;
#ifdef SC_SHEET
vec4 sheet = texture2D( map, vMapUv );
decalAlpha = sheet.a;
diffuseColor.rgb *= sheet.rgb;
#ifdef SC_VERTEX_COLOUR
decalAlpha *= vScColor.a;
diffuseColor.rgb *= vScColor.rgb;
#endif
// Above the cutoff the sheet's alpha is glow, not coverage.
if ( uGlowCutoff > 0.0 ) decalAlpha = min( decalAlpha / uGlowCutoff, 1.0 );
decalAlpha = shapedAlpha( decalAlpha, uAlphaMul, uFalloff );
#endif
#ifdef SC_STENCIL
StencilValues stencil = readStencil( vMapUv, uDecalWear );
#ifdef SC_SHEET
diffuseColor.rgb = diffuseColor.rgb * ( 1.0 - stencil.alpha ) + stencil.color;
decalAlpha = decalAlpha * ( 1.0 - stencil.alpha ) + stencil.alpha;
#else
diffuseColor.rgb = stencil.color;
decalAlpha = stencil.alpha;
#endif
#endif
if ( decalAlpha < uAlphaRef ) discard;
#ifdef SC_BLEND
diffuseColor.a = decalAlpha * uOpacity;
#if defined( SC_SHEET ) && ! defined( SC_ENGRAVED )
diffuseColor.a *= uColourOpacity;
#endif
#else
diffuseColor.a = 1.0;
#endif
#ifdef SC_RELIEF
// Blended as host x this: 1 leaves the host alone.
diffuseColor = vec4( mix( vec3( 1.0 ), diffuseColor.rgb, diffuseColor.a ), 1.0 );
#endif`]
		);
	};
	// A mesh without vertex colours reads white.
	const whiteVertices = { defaultAttributeValues: { scColor: [1, 1, 1, 1] }, userData: { noShadow: true } };
	const key = `meshDecal-${defines.join('-')}`;

	if (relief) {
		const m = new THREE.MeshBasicMaterial({ color: color(s.diffuse), map, toneMapped: false });
		Object.assign(m, whiteVertices);
		m.blending = THREE.CustomBlending;
		m.blendSrc = THREE.ZeroFactor;
		m.blendDst = THREE.SrcColorFactor;
		m.blendSrcAlpha = THREE.ZeroFactor;
		m.blendDstAlpha = THREE.OneFactor;
		overlay(m);
		m.customProgramCacheKey = () => key;
		m.onBeforeCompile = patch;
		return m;
	}

	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), map, metalness: 0, roughness: 1 });
	Object.assign(m, whiteVertices);
	const nrm = file('TexSlot3');
	const bumps = nrm && isNormal(nrm) ? nrm : undefined;
	const specFile = file('TexSlot2');
	const [normalMap, roughnessMap, specMap] = await Promise.all([
		bumps ? lib.texture(bumps, 'normal') : null,
		bumps && hasGloss(bumps) ? lib.texture(bumps, 'gloss') : null,
		specFile ? lib.texture(specFile, 'color') : null
	]);
	Object.assign(m, { normalMap, roughnessMap });
	const engraved = blended && !!sheet && !!m.normalMap && uniforms.uColourOpacity.value < 1;
	if (engraved) defines.push('SC_ENGRAVED');
	const gloss = m.roughnessMap ? 'texture2D( roughnessMap, vRoughnessMapUv ).g * uGlossMul' : 'uGlossMul';
	if (blended) overlay(m);
	else liftOff(m);
	if (engraved) reliefBlending(m);
	m.customProgramCacheKey = () => `${key}${engraved ? '-engraved' : ''}${specMap ? '-spec' : ''}`;
	m.onBeforeCompile = (shader) => {
		patch(shader);
		Object.assign(shader.uniforms, {
			uGlossMul: { value: s.shininess / 255 },
			uF0: { value: color(s.specular) },
			uSpecMap: { value: specMap }
		});
		shader.fragmentShader = withF0(
			swap(
				shader.fragmentShader,
				['#include <common>', `#include <common>\nuniform float uGlossMul;\nuniform vec3 uF0;${specMap ? '\nuniform sampler2D uSpecMap;' : ''}`],
				['#include <roughnessmap_fragment>', `vec3 decalF0 = ${specMap ? 'uF0 * texture2D( uSpecMap, vMapUv ).rgb' : 'uF0'};
float roughnessFactor = 1.0 - ${gloss};
#ifdef SC_STICKER
#ifdef SC_SHEET
decalF0 = decalF0 * ( 1.0 - stencil.alpha ) + stencil.f0;
roughnessFactor = 1.0 - ( ( 1.0 - roughnessFactor ) * ( 1.0 - stencil.alpha ) + stencil.gloss );
#else
decalF0 = stencil.f0;
roughnessFactor = 1.0 - stencil.gloss;
#endif
#endif`],
				[IBL_LINE, SPECULAR_ONLY_IBL]
			),
			'decalF0'
		);
		if (engraved) shader.fragmentShader = withRelief(shader.fragmentShader, 'uColourOpacity');
	};
	return m;
}
