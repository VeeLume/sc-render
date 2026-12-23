// HumanSkin_V2: Rules from the game's shader source, by way of
// StarBreaker (preview_skin.rs): `SKIN_GLSL`. TexSlot1 is
// moved from SourceAverageColor to FinalSkinTone where
// TexSlot7 says so, then freckles and sun spots (TexSlot5
// mask, 10 id), the tattoo (9) and three makeup layers (13 to
// 15). Specular x TexSlot4, gloss Shininess / 255 x TexSlot2
// x 0.8. A makeup's own shine is inferred. Light that
// scatters in the skin is a fit (SKIN_LIGHT_GLSL); wrinkles,
// sweat and the pore detail are not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { PartLook, SubMaterialInfo } from '../types';
import { IBL_LINE, SPECULAR_ONLY_IBL, patchChunk, withF0, swap } from './patch';
import { valuesOf, isNormal, hasGloss, color, WHITE, grey } from './values';

/** Where a tattoo or makeup picture lies on the skin: a grid of 8 x 8 tiles. */
const tilesOf = (v: ReturnType<typeof valuesOf>, prefix: string) =>
	new THREE.Vector4(v.num(`${prefix}NumTilesU`, 8), v.num(`${prefix}NumTilesV`, 8), v.num(`${prefix}OffsetU`, 0), v.num(`${prefix}OffsetV`, 0));

/**
 * Light that enters skin comes out a little further on, red the furthest: it
 * reaches past the edge of the lit side. A fit to the look in the game, which
 * blurs the light on the screen instead. The fine normal map shapes the shine
 * more than the scattered light.
 */
const SKIN_LIGHT_GLSL = `
void RE_Direct_Skin( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	vec3 L = directLight.direction;
	float dotNL = clamp( dot( geometryNormal, L ), 0.0, 1.0 );
	reflectedLight.directSpecular += dotNL * directLight.color * BRDF_GGX( L, geometryViewDir, geometryNormal, material );
	const vec3 reach = vec3( 0.36, 0.22, 0.17 );
	float smoothNL = dot( normalize( vNormal ), L );
	vec3 bent = mix( vec3( dot( geometryNormal, L ) ), vec3( smoothNL ), vec3( 0.7, 0.45, 0.3 ) );
	vec3 lit = clamp( ( bent + reach ) / ( 1.0 + reach ), 0.0, 1.0 );
	// Skin facing the light keeps its own colour.
	reflectedLight.directDiffuse += pow( lit, 1.0 + reach ) * directLight.color * BRDF_Lambert( material.diffuseColor );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Skin`;

/** How far off the skin its shadows are looked up, in cell units (a figure is about 1 tall). */
const SKIN_SHADOW_LIFT = '0.001';

/** The skin's colour, step by step as the game's shader builds it. */
const SKIN_GLSL = `
float skinLum( vec3 c ) {
	return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
}
vec3 skinTone( vec3 albedo, vec2 mask ) {
	vec3 d = abs( albedo - uToneSource );
	float shift = skinLum( uTone ) - skinLum( uToneSource );
	float detail = mix( uToneDetail, min( uToneDetail, 1.0 ), clamp( max( max( d.r, d.g ), d.b ) * 4.0, 0.0, 1.0 ) );
	detail *= shift < 0.0 ? 1.0 + clamp( -2.0 * shift, 0.0, 1.0 ) : 1.0 / ( 1.0 + clamp( shift, 0.0, 1.0 ) );
	detail *= mask.y;
	vec3 details = albedo / max( uToneSource, 1e-6 );
	details.gb = mix( details.gb, vec2( dot( details.gb, vec2( 0.7, 0.3 ) ) ), clamp( 4.0 * abs( uToneSource.g - uTone.g ), 0.0, 1.0 ) );
	vec3 toned = clamp( pow( max( details, 1e-6 ), vec3( detail ) ) * uTone, 0.0, 1.0 );
	return mix( albedo, toned, mask.x );
}
vec2 skinTile( vec2 uv, vec4 tiles, float mirror ) {
	vec2 t = uv - 0.0625 * ( 8.0 - tiles.xy + mod( tiles.xy, 2.0 ) * vec2( 1.0, -1.0 ) );
	t += 0.125 * tiles.zw * vec2( -1.0, 1.0 );
	t /= 0.125 * tiles.xy;
	if ( mirror > 0.5 ) {
		float u = mirror == 2.0 ? t.x : 1.0 - t.x;
		t.x = mirror == 1.0 ? abs( u * 2.0 - 1.0 ) : u * 2.0 - 1.0;
	}
	return t;
}
bool inTile( vec2 t ) {
	return t.x >= 0.0 && t.x < 1.0 && t.y >= 0.0 && t.y < 1.0;
}
#ifdef SC_BLEMISH
vec3 blemish( vec3 albedo, vec2 look, float mask, float id, float dark ) {
	float melanin = min( dark + ( 1.0 - id ) * 0.2, 1.0 );
	vec3 spot = mix( vec3( 0.53948, 0.158961, 0.068478 ), vec3( 0.004391, 0.003035, 0.001821 ), melanin );
	return mix( albedo, spot, look.x >= id ? mask * look.y : 0.0 );
}
#endif
#ifdef SC_TATTOO
vec3 tattooInk( vec2 uv ) {
	vec2 t = skinTile( uv, uTattooTiles, uTattoo.z );
	// Read before the branch: derivatives need every pixel.
	vec4 tex = texture2D( uTattooMap, t );
	if ( ! inTile( t ) ) return vec3( 1.0 );
	float angle = uTattoo.x * 6.2831853;
	float s = sin( angle ) * 0.57735, c = cos( angle ), third = ( 1.0 - c ) / 3.0;
	vec3 r = sqrt( tex.rgb );
	vec3 turned = clamp( vec3(
		dot( vec3( c + third, third - s, third + s ), r ),
		dot( vec3( third + s, c + third, third - s ), r ),
		dot( vec3( third - s, third + s, c + third ), r ) ), 0.0, 1.0 );
	vec3 ink = mix( tex.rgb, turned * turned, tex.a );
	ink.rg = clamp( ink.rg + 0.1 * uTattoo.y, 0.0, 1.0 );
	return mix( vec3( 1.0 ), ink, clamp( 1.0 - uTattoo.y * 0.3, 0.0, 1.0 ) );
}
#endif
#ifdef SC_MAKEUP
struct SkinValues {
	vec3 color;
	vec3 f0;
	float gloss;
};
void makeup( inout SkinValues v, vec4 texel, vec2 t, float cavity, vec4 opacity, vec3 colors[ 3 ], vec3 smoothness, vec3 metal ) {
	if ( ! inTile( t ) ) return;
	vec3 a = texel.rgb * opacity.rgb;
	a.g *= 1.0 - a.r;
	a.b *= 1.0 - a.r - a.g;
	a *= mix( 1.0, cavity, opacity.w );
	float sum = a.r + a.g + a.b;
	v.color *= 1.0 - sum;
	v.f0 *= 1.0 - sum;
	v.gloss = v.gloss * ( 1.0 - sum ) + dot( smoothness, a );
	for ( int i = 0; i < 3; i ++ ) {
		vec3 c = colors[ i ];
		c *= clamp( 0.45 / max( dot( c, vec3( 0.1, 0.7, 0.2 ) ), 0.01 ), 0.0, 1.0 );
		v.color += c * ( 1.0 - metal[ i ] ) * a[ i ];
		v.f0 += mix( vec3( 0.04 ), c, metal[ i ] ) * a[ i ];
	}
}
#endif`;

/**
 * Skin. `look`: a saved character's tone, blemishes, tattoo and makeup. The
 * game turns those on for the characters its customizer edits, whatever the
 * material's own features say.
 */
export async function skin(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material> {
	const v = valuesOf(s, look);
	const { has } = v;
	const read = async (name: string, kind: 'color' | 'normal' | 'gloss' = 'color') => {
		const file = v.file(name);
		return file ? lib.texture(file, kind) : null;
	};
	const tone = v.rgb('FinalSkinTone');
	const source = v.rgb('SourceAverageColor');
	const toned = !!tone && !!source && (!!look || has('TONE_ADJUSTMENT'));
	const custom = !!look || has('CUSTOMISATION_ADVANCED');
	const freckled = custom && v.num('FrecklesOpacity', 0) + v.num('SunSpotsOpacity', 0) > 0;
	const opacityOf = (n: number) =>
		new THREE.Vector4(
			v.num(`Makeup${n}OpacityR`, 1),
			v.num(`Makeup${n}OpacityG`, 1),
			v.num(`Makeup${n}OpacityB`, 1),
			v.num(`Makeup${n}CavityWeight`, 0)
		);
	const painted = [1, 2, 3].filter((n) => {
		const o = opacityOf(n);
		return custom && Math.max(o.x, o.y, o.z) > 0;
	});
	const normalFile = v.file('TexSlot2');
	const bumpy = !!normalFile && isNormal(normalFile);
	const [map, normal, gloss, spec, toneMask, blemishMask, blemishId, tattoo, ...masks] = await Promise.all([
		read('TexSlot1'),
		bumpy ? read('TexSlot2', 'normal') : null,
		bumpy && hasGloss(normalFile) ? read('TexSlot2', 'gloss') : null,
		has('SPECULAR_MAP') || custom ? read('TexSlot4') : null,
		toned ? read('TexSlot7') : null,
		freckled ? read('TexSlot5') : null,
		freckled ? read('TexSlot10') : null,
		custom ? read('TexSlot9') : null,
		...painted.map((n) => read(`TexSlot${12 + n}`))
	]);
	const layers = painted.map((n, i) => ({ n, mask: masks[i] })).filter((l) => l.mask);

	// The side in the light casts the shadow: by three's default, the side away
	// from it, the underside of the jaw would still be lit.
	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), metalness: 0, roughness: 1, shadowSide: THREE.FrontSide });
	m.map = map ?? WHITE;
	m.normalMap = normal;
	const defines = [
		toned ? 'SC_TONE' : '',
		toneMask ? 'SC_TONE_MASK' : '',
		gloss ? 'SC_GLOSS' : '',
		spec ? 'SC_SPEC' : '',
		blemishMask && blemishId ? 'SC_BLEMISH' : '',
		tattoo ? 'SC_TATTOO' : '',
		layers.length ? 'SC_MAKEUP' : ''
	].filter(Boolean);
	const uniforms: Record<string, THREE.IUniform> = {
		uTone: { value: tone ?? grey(1) },
		uToneSource: { value: source ?? grey(1) },
		uToneDetail: { value: v.num('SourceDetail', 1) },
		uToneMask: { value: toneMask },
		uSkinF0: { value: color(s.specular) },
		uSkinGloss: { value: (s.shininess / 255) * 0.8 },
		uGlossMap: { value: gloss },
		uSpecMap: { value: spec },
		uBlemishMask: { value: blemishMask },
		uBlemishId: { value: blemishId },
		// Amount and opacity of freckles, then of sun spots.
		uFreckles: { value: new THREE.Vector2(v.num('FrecklesAmount', 0), v.num('FrecklesOpacity', 0)) },
		uSunSpots: { value: new THREE.Vector2(v.num('SunSpotsAmount', 0), v.num('SunSpotsOpacity', 0)) },
		uTattooMap: { value: tattoo },
		uTattooTiles: { value: tilesOf(v, 'Tattoo') },
		// Hue rotation, age, mirror.
		uTattoo: { value: new THREE.Vector3(v.num('TattooHueRotation', 0), v.num('TattooAge', 0), v.num('TattooMirror', 0)) }
	};
	const perColour = (n: number, name: string, fallback: number) =>
		new THREE.Vector3(...(['R', 'G', 'B'].map((c) => v.num(`Makeup${n}${name}${c}`, fallback)) as [number, number, number]));
	layers.forEach(({ n, mask }, i) => {
		uniforms[`uMakeupMap${i}`] = { value: mask };
		uniforms[`uMakeupTiles${i}`] = { value: tilesOf(v, `Makeup${n}`) };
		uniforms[`uMakeupOpacity${i}`] = { value: opacityOf(n) };
		uniforms[`uMakeupColour${i}`] = { value: ['R', 'G', 'B'].map((c) => v.rgb(`Makeup${n}Diffuse${c}`) ?? grey(0.5)) };
		uniforms[`uMakeupSmooth${i}`] = { value: perColour(n, 'Smoothness', 0.5) };
		uniforms[`uMakeupMetal${i}`] = { value: perColour(n, 'Metalness', 0) };
	});
	m.customProgramCacheKey = () => `skin-${layers.length}-${defines.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, uniforms);
		// Skin must not shadow itself where its light bleeds past the edge.
		const bias = 'spotLightShadows[ i ].shadowNormalBias';
		shader.vertexShader = patchChunk(shader.vertexShader, 'shadowmap_vertex', bias, `( ${bias} + ${SKIN_SHADOW_LIFT} )`);
		shader.fragmentShader = withF0(
			swap(
				shader.fragmentShader,
				['#include <common>', `#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}uniform vec3 uTone, uToneSource, uSkinF0, uTattoo;
uniform float uToneDetail, uSkinGloss;
uniform vec2 uFreckles, uSunSpots;
uniform vec4 uTattooTiles;
uniform sampler2D uToneMask, uGlossMap, uSpecMap, uBlemishMask, uBlemishId, uTattooMap;
${layers
	.map(
		(_, i) => `uniform sampler2D uMakeupMap${i};
uniform vec4 uMakeupTiles${i}, uMakeupOpacity${i};
uniform vec3 uMakeupColour${i}[ 3 ], uMakeupSmooth${i}, uMakeupMetal${i};`
	)
	.join('\n')}
vec3 skinF0;
float skinGloss;${SKIN_GLSL}`],
				['#include <map_fragment>', `#include <map_fragment>
#ifdef SC_TONE
vec2 toneMask = vec2( 1.0 );
#ifdef SC_TONE_MASK
toneMask = texture2D( uToneMask, vMapUv ).rg;
#endif
diffuseColor.rgb = skinTone( diffuseColor.rgb, toneMask );
#endif
#ifdef SC_BLEMISH
vec2 spots = texture2D( uBlemishMask, vMapUv ).rg;
vec2 spotIds = texture2D( uBlemishId, vMapUv ).rg;
float dark = 1.0 - clamp( ( skinLum( diffuseColor.rgb ) - 0.004 ) / 0.396, 0.0, 1.0 );
diffuseColor.rgb = blemish( diffuseColor.rgb, uFreckles, spots.r, spotIds.r, dark );
diffuseColor.rgb = blemish( diffuseColor.rgb, uSunSpots, spots.g, spotIds.g, dark );
#endif
#ifdef SC_TATTOO
diffuseColor.rgb *= tattooInk( vMapUv );
#endif
skinGloss = uSkinGloss;
#ifdef SC_GLOSS
skinGloss *= texture2D( uGlossMap, vMapUv ).g;
#endif
vec3 skinSpec = vec3( 1.0 );
#ifdef SC_SPEC
skinSpec = texture2D( uSpecMap, vMapUv ).rgb;
#endif
skinF0 = uSkinF0 * skinSpec;
#ifdef SC_MAKEUP
SkinValues made = SkinValues( diffuseColor.rgb, skinF0, skinGloss );
float cavity = skinLum( skinSpec );
vec2 paintUv;
${layers
	.map(
		(_, i) => `paintUv = skinTile( vMapUv, uMakeupTiles${i}, 0.0 );
makeup( made, texture2D( uMakeupMap${i}, paintUv ), paintUv, cavity, uMakeupOpacity${i}, uMakeupColour${i}, uMakeupSmooth${i}, uMakeupMetal${i} );`
	)
	.join('\n')}
diffuseColor.rgb = made.color;
skinF0 = made.f0;
skinGloss = made.gloss;
#endif`],
				['#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - clamp( skinGloss, 0.0, 1.0 );'],
				['#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>${SKIN_LIGHT_GLSL}`],
				[IBL_LINE, SPECULAR_ONLY_IBL]
			),
			'skinF0'
		);
	};
	return m;
}
