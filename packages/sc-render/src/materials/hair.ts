// HairPBR: Hair, brows, lashes, scalp caps (rules from the game's
// hair shader): TexSlot1 opacity, to the 2/3.
// Colour from melanin: m = BaseMelanin + noise^2 x
// BaseMelaninVariation, M = -ln(1 - m^2), absorption
// M(1-r)(0.5028, 0.8364, 1.644) + M r (0.3391, 0.9464, 3.4825)
// (r = BaseMelaninRedness), colour = exp(-5.8884 sqrt(abs.))
// x BaseTintColor. Dye: DyeColor (x the dye map, absent here)
// with pigment variation, coverage DyeAmount broken up by
// noise, fading in along the strand (vertex colour R) past
// DyeShift over DyeFadeout. Roughness 0.15 + 0.85 (1 -
// Smoothness). Opacity (red) grows by mip x 0.125 x
// OpacityMipScale, the mip counted from the file's largest.
// With CARD_ID_MAP the noise is TexSlot4, one value per
// strand, and the melanin varies around it: (id - 0.5) x
// BaseMelaninVariation x 0.5; else the engine's noise texture,
// a procedural stand-in here. PixelDepthOffset is not used:
// the game smooths its noise over time, here it only sinks
// lashes and brows into the skin.
// - HAIR_COAT (stubble, the skin under brows) has no strands
//   and blends: opacity ^ (0.8 / OpacityMapGamma), dyed at
//   the fixed length 0.015.
// - HAIR_CAP (the scalp's shade under the hair) blends too:
//   TexSlot1 colour and alpha x BaseTintColor, no shine.
// Light: `HAIR_LIGHT_GLSL`, the game's own, with the mesh's
// baked occlusion (vertex colour G, B).
import * as THREE from 'three';
import type { Library } from '../library';
import type { PartLook, SubMaterialInfo } from '../types';
import { overlay } from './overlay';
import { IBL_LINE, SPECULAR_ONLY_IBL, patchChunk, swap } from './patch';
import { valuesOf, slot, color, grey } from './values';

/**
 * What a surface is drawn with a second time, after everything solid: the
 * edges of hair strands are finer than a pixel, so their solid middle is drawn
 * first and the rest blends over it.
 */
export const softEdges = new WeakMap<THREE.Material, THREE.Material>();

/** The scalp's shade under the hair: a soft layer without shine. */
export async function hairCap(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material | null> {
	const v = valuesOf(s, look);
	const file = v.file('TexSlot1');
	const map = file ? await lib.texture(file, 'color') : null;
	if (!map) return null;
	const m = new THREE.MeshLambertMaterial({ map, color: color(s.diffuse).multiply(v.rgb('BaseTintColor') ?? grey(1)) });
	overlay(m);
	m.userData.onSkin = true;
	m.userData.noShadow = true;
	return m;
}

/**
 * The level of a hair's opacity map (counted from the file's largest) that the
 * game shows with the whole character in view. A fit, on screenshots: closer
 * up, hair stays as closed as there.
 */
const HAIR_FAR_LEVEL = 6;

/** Which way the strands run here: `scAlong`, the mesh's v direction (`strandsAlong`). */
const HAIR_ALONG_GLSL = `hairAlong = dot( vAlong, vAlong ) > 1e-12 ? normalize( vAlong ) : normalize( cross( normal, vec3( 1.0, 0.0, 0.0 ) ) );`;

/**
 * Light on hair, the game's own (`HairShading`, HairPBR): strands are lit by
 * their direction, not by the face of the card they are painted on. Light
 * passes from strand to strand and takes their colour each time, so hair is
 * deeper in colour where the mesh's baked occlusion says it lies inside. Then
 * three highlights: off the surface, through the strand, and back from inside.
 *
 * Under a lamp that casts no shadow, how much of the hair lies before the light
 * is told from the model's normals, which follow the hairdo as a whole.
 */
const HAIR_LIGHT_GLSL = `
vec3 hairAlong;
bool hairShadowed = false;
float hairFresnel( float c ) {
	return 0.045 + 0.955 * pow( clamp( 1.0 - c, 0.0, 1.0 ), 5.0 );
}
float hairLobe( float width, float x, float extra ) {
	return PI * exp( extra - 0.5 * x * x / ( width * width ) ) / ( 2.5066283 * width );
}
vec3 hairShading( vec3 colour, vec3 L, vec3 V, bool casting, float shadow, float rough ) {
	const float shift = 0.0436332;
	vec3 T = hairAlong;
	float sinL = clamp( dot( T, L ), -1.0, 1.0 );
	float sinV = clamp( dot( T, V ), -1.0, 1.0 );
	vec3 N = normalize( V - T * sinV + 1e-5 );
	float scale = clamp( 0.5 / max( max( colour.r, colour.g ), colour.b ), 0.0, 1.0 );
	vec3 deep = colour * scale;
	float darkest = log2( max( max( deep.r, deep.g ), deep.b ) );
	float bounces = max( pow( 1.0 - shadow, 4.0 ) * log2( 0.003 ) / darkest, ( 1.0 - hairOcclusion ) * ( 1.0 - 0.5 * sinL * sinL ) * log2( 0.1 ) / darkest );
	vec3 scattered = pow( deep, vec3( bounces ) ) / scale;
	float wrapped = clamp( ( dot( N, L ) + 1.0 ) * 0.25, 0.0, 1.0 );
	float kajiya = ( 1.0 - abs( sinL ) ) * ( 1.0 - abs( sinL ) );
	vec3 light = mix( wrapped, kajiya, casting ? 0.8 : 0.1 ) * colour * 0.5 * scattered;
	float cosV = max( sqrt( 1.0 - sinV * sinV ), 0.05 );
	vec3 Lp = L - sinL * T;
	vec3 Vp = V - sinV * T;
	float cosPhi = dot( Lp, Vp ) * inversesqrt( dot( Lp, Lp ) * dot( Vp, Vp ) + 1e-5 );
	float cosHalf = sqrt( clamp( 0.5 + 0.5 * cosPhi, 0.0, 1.0 ) );
	float f = hairFresnel( cosV );
	float width = rough * rough;
	float along = sinL + sinV;
	// The first is kept from getting finer than a pixel, where it sparkles,
	// and limited: the game smooths such dots over time.
	const vec3 luma = vec3( 0.2126, 0.7152, 0.0722 );
	light += min( hairLobe( max( width * cosHalf, 0.08 ), along - 2.0 * shift, 0.0 ) * cosHalf * ( 0.2 + hairGlint ) * hairFresnel( sqrt( clamp( 0.5 + 0.5 * dot( V, L ), 0.0, 1.0 ) ) ) * mix( 1.0, 0.1, clamp( -dot( V, L ), 0.0, 1.0 ) ) * hairReflectance * sqrt( scattered ), vec3( 0.25 ) );
	light += hairLobe( width * 0.5, along + shift, -3.65 * cosPhi - 3.98 ) * pow( colour, vec3( 0.5 / cosV ) ) * ( 1.0 - f ) * ( 1.0 - f ) * 0.1 * dot( scattered, luma );
	light += hairLobe( width * 2.0, along + 4.0 * shift, 17.0 * cosHalf - 16.78 ) * ( 0.8 + 4.0 * hairGlint ) * pow( colour, vec3( 1.0 / cosV ) ) * ( 1.0 - f ) * ( 1.0 - f ) * f * scattered;
	if ( ! casting ) light *= 0.2 + 0.8 * clamp( dot( N, L ), 0.0, 1.0 );
	return light;
}
void RE_Direct_Hair( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	float shadow = mix( 0.5, 1.0, smoothstep( -0.6, 0.9, dot( normalize( vNormal ), directLight.direction ) ) );
	reflectedLight.directDiffuse += RECIPROCAL_PI * directLight.color * hairShading( material.diffuseColor, directLight.direction, geometryViewDir, hairShadowed, shadow, hairRough );
}
void hairSurroundings( vec3 irradiance, vec3 V, vec3 colour, inout ReflectedLight reflectedLight ) {
	vec3 N = normalize( V - hairAlong * dot( hairAlong, V ) + 1e-5 );
	reflectedLight.indirectDiffuse += RECIPROCAL_PI * irradiance * hairShading( colour, N, V, false, 1.0, hairRough + 0.15 );
}
void RE_IndirectDiffuse_Hair( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	hairSurroundings( irradiance, geometryViewDir, material.diffuseColor, reflectedLight );
}
void RE_IndirectSpecular_Hair( const in vec3 radiance, const in vec3 irradiance, const in vec3 clearcoatRadiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	hairSurroundings( irradiance, geometryViewDir, material.diffuseColor, reflectedLight );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Hair
#undef RE_IndirectDiffuse
#define RE_IndirectDiffuse RE_IndirectDiffuse_Hair
#undef RE_IndirectSpecular
#define RE_IndirectSpecular RE_IndirectSpecular_Hair`;

const SPOT_LINE = 'spotLight = spotLights[ i ];';

/** How far off the hair its shadows are looked up, in cell units: `hairShading` has its own shade within the hair. */
const HAIR_SHADOW_LIFT = '0.008';

/**
 * `look`: a saved character's dye for this item.
 */
export async function hair(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material> {
	const v = valuesOf(s, look);
	const { num, has } = v;
	const coat = has('HAIR_COAT');
	const idFile = has('CARD_ID_MAP') ? v.file('TexSlot4') : undefined;
	const idMap = idFile ? await lib.texture(idFile, 'color') : null;
	// A cap without melanin params (a scalp under the hair) keeps its Diffuse.
	const hasMelanin = s.params.some(([k]) => k === 'BaseMelanin');
	const opacity = slot(s, 'TexSlot1');
	const alphaMap = opacity ? await lib.texture(opacity.file, 'color') : null;
	const uniforms = {
		uMelanin: { value: num('BaseMelanin', 0.5) },
		uRedness: { value: num('BaseMelaninRedness', 0) },
		uMelaninVar: { value: num('BaseMelaninVariation', 0) },
		uTint: { value: v.rgb('BaseTintColor') ?? grey(1) },
		uDyeColor: { value: v.rgb('DyeColor') ?? grey(1) },
		uDyeAmount: { value: num('DyeAmount', 0) },
		uDyeFadeout: { value: num('DyeFadeout', 0) },
		uDyeShift: { value: num('DyeShift', 0) },
		uDyeVar: { value: num('DyePigmentVariation', 0) },
		uSmooth: { value: num('Smoothness', 0.5) },
		uAmbientOcclusion: { value: num('AmbientOcclusion', 2) },
		uSpecularVariation: { value: num('SpecularVariation', 0.25) },
		uRootOcclusion: { value: num('SpecularRootOcclusion', 0) },
		uDiffuse: { value: color(s.diffuse) },
		uMelaninColor: { value: hasMelanin ? 1 : 0 },
		uOpacityMipScale: { value: num('OpacityMipScale', 1) },
		uHairId: { value: idMap },
		uSkipped: { value: (alphaMap?.userData.skipped as number | undefined) ?? 0 },
		uCoatGamma: { value: 0.8 / Math.max(num('OpacityMapGamma', 1), 1e-3) }
	};
	const defines = [coat ? '#define SC_COAT' : '', idMap ? '#define SC_HAIR_ID' : ''].filter(Boolean).join('\n');
	const compile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
		Object.assign(shader.uniforms, uniforms);
		const bias = 'spotLightShadows[ i ].shadowNormalBias';
		shader.vertexShader = swap(
			patchChunk(shader.vertexShader, 'shadowmap_vertex', bias, `( ${bias} + ${HAIR_SHADOW_LIFT} )`),
			['#include <common>', '#include <common>\nattribute vec4 scColor;\n// How far along the strand, and twice how open it lies.\nvarying vec3 vStrand;\nvarying vec2 vHairUv;\nattribute vec3 scAlong;\nvarying vec3 vAlong;'],
			['#include <uv_vertex>', '#include <uv_vertex>\nvStrand = scColor.rgb;\nvHairUv = uv;'],
			['#include <skinnormal_vertex>', `#include <skinnormal_vertex>
vAlong = scAlong;
#ifdef USE_SKINNING
vAlong = ( skinMatrix * vec4( vAlong, 0.0 ) ).xyz;
#endif
vAlong = ( modelViewMatrix * vec4( vAlong, 0.0 ) ).xyz;`]
		);
		shader.fragmentShader = swap(
			shader.fragmentShader,
			['#include <common>', `#include <common>
${defines}
#ifdef SC_HAIR_ID
uniform sampler2D uHairId;
#endif
uniform float uCoatGamma;
uniform float uMelanin, uRedness, uMelaninVar, uDyeAmount, uDyeFadeout, uDyeShift, uDyeVar, uSmooth, uMelaninColor, uOpacityMipScale;
uniform vec3 uTint, uDyeColor, uDiffuse;
uniform float uAmbientOcclusion, uSpecularVariation, uRootOcclusion;
varying vec3 vStrand;
varying vec2 vHairUv;
varying vec3 vAlong;
uniform float uSkipped;
float hairHash( float i ) { return fract( sin( i * 12.9898 ) * 43758.5453 ); }
float hairNoise( float x ) {
	float i = floor( x );
	return mix( hairHash( i ), hairHash( i + 1.0 ), smoothstep( 0.0, 1.0, fract( x ) ) );
}
#define HAIR_FAR_LEVEL ${HAIR_FAR_LEVEL.toFixed(1)}
float hairVar;
float hairOcclusion = 1.0, hairReflectance = 1.0, hairGlint = 0.05, hairRough = 0.5;`],
			['#include <color_fragment>', `#include <color_fragment>
#if defined( SC_HAIR_ID )
hairVar = texture2D( uHairId, vHairUv ).r;
#elif defined( SC_COAT )
hairVar = 0.0;
#else
hairVar = clamp( hairNoise( vHairUv.x * 50.0 ) * 1.8 - 0.4, 0.0, 1.0 );
#endif
vec3 hairCol = uDiffuse;
if ( uMelaninColor > 0.5 ) {
#ifdef SC_HAIR_ID
	float mel = clamp( uMelanin + ( hairVar - 0.5 ) * uMelaninVar * 0.5, 0.0, 1.0 );
#else
	float mel = clamp( uMelanin + hairVar * hairVar * uMelaninVar, 0.0, 1.0 );
#endif
	float M = -log( max( 1.0 - mel * mel, 1e-4 ) );
	vec3 absorb = vec3( 0.5028, 0.8364, 1.644 ) * ( M * ( 1.0 - uRedness ) ) + vec3( 0.339056, 0.946381, 3.482497 ) * ( M * uRedness );
	hairCol = exp( -sqrt( absorb ) * 5.8884144 ) * uTint;
	if ( uDyeAmount > 0.0 ) {
		vec3 dye = clamp( sqrt( uDyeColor ) + ( 0.5 - hairVar ) * 0.75 * uDyeVar, 0.0, 1.0 );
		float a = uDyeAmount;
#if defined( SC_HAIR_ID ) || defined( SC_COAT )
		float speck = hairVar;
#else
		float speck = clamp( hairNoise( vHairUv.y * 120.0 + vHairUv.x * 37.0 ) * 1.8 - 0.4, 0.0, 1.0 );
#endif
#ifdef SC_COAT
		float strand = 0.015;
#else
		float strand = max( vStrand.x, 0.001 );
#endif
		float cover = mix( sqrt( clamp( ( a - speck ) * 2.0, 0.0, 1.0 ) ), 1.0, a * a );
		float along = smoothstep( 0.0, max( uDyeFadeout, 0.001 ), clamp( strand - uDyeShift, 0.0, 1.0 ) );
		hairCol = mix( hairCol, mix( hairCol, dye * dye, cover ), along );
	}
	hairCol = clamp( hairCol * uDiffuse, 1e-4, 0.99 );
}
diffuseColor.rgb = hairCol;`],
			['#include <alphamap_fragment>', // Opacity is the map's red channel (BC5), thickened in smaller
				// mips so strands stay solid at a distance. The game draws a
				// strand's pixel where noise^1.5 is below its opacity, so on
				// average opacity^(2/3) of them; strands facing the camera
				// read a sharper mip.
				`vec2 opacPx = vAlphaMapUv * vec2( textureSize( alphaMap, 0 ) );
vec2 opacDx = dFdx( opacPx );
vec2 opacDy = dFdy( opacPx );
float opacLod = uSkipped + 0.5 * log2( max( max( dot( opacDx, opacDx ), dot( opacDy, opacDy ) ), 1e-8 ) );
#ifdef SC_COAT
diffuseColor.a *= pow( texture2D( alphaMap, vAlphaMapUv ).r, uCoatGamma ) * ( 1.0 + max( opacLod, 0.0 ) * 0.125 );
#else
float facing = dot( normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) ), normalize( vViewPosition ) );
facing *= facing;
float opacBias = -1.5 * facing;
float strandOpacity = texture2D( alphaMap, vAlphaMapUv, opacBias ).r;
strandOpacity *= mix( 1.0 + max( opacLod + opacBias, 0.0 ) * 0.125 * uOpacityMipScale, 1.0, facing );
diffuseColor.a *= pow( clamp( strandOpacity, 0.0, 1.0 ), 2.0 / 3.0 );
// The game's hair closes with distance, and play never comes near enough to
// see it open. Closer than that, what the far level would cover on top is
// laid between the strands.
float farMean = textureLod( alphaMap, vAlphaMapUv, max( HAIR_FAR_LEVEL - uSkipped, 0.0 ) ).r;
float farCover = pow( clamp( farMean * mix( 1.0 + HAIR_FAR_LEVEL * 0.125 * uOpacityMipScale, 1.0, facing ), 0.0, 1.0 ), 2.0 / 3.0 );
float between = clamp( ( farCover - farMean ) / max( 1.0 - farMean, 1e-3 ), 0.0, 1.0 ) * clamp( HAIR_FAR_LEVEL - opacLod, 0.0, 1.0 );
#ifndef SC_SOLID
diffuseColor.a = 1.0 - ( 1.0 - diffuseColor.a ) * ( 1.0 - between );
#endif
#endif`],
			['#include <roughnessmap_fragment>', `hairRough = 0.15 + ( 1.0 - uSmooth ) * 0.85;
hairRough = mix( hairRough, max( hairRough - 0.1, 0.15 ), smoothstep( 0.7, 0.8, hairVar ) );
hairReflectance = clamp( uSmooth * 10.0, 0.0, 1.0 );
float hairSpread = hairVar + 1.0 - sqrt( uSpecularVariation ) * 0.7;
hairReflectance *= clamp( hairSpread * hairSpread, 0.0, 1.0 );
#ifndef SC_COAT
float fromRoot = clamp( vStrand.x / 0.08, 0.0, 1.0 );
hairReflectance *= mix( 1.0 - 0.66 * uRootOcclusion, 1.0, fromRoot * fromRoot );
// The game lets single strands glint and smooths them over time; their mean.
hairGlint = 0.094;
hairOcclusion = pow( max( 1e-5, max( vStrand.y, vStrand.z ) ), ( 1.5 - dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) * 0.75 ) * uAmbientOcclusion );
#endif
float roughnessFactor = hairRough;`],
			['#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>${HAIR_LIGHT_GLSL}`],
			['#include <lights_physical_fragment>', `#include <lights_physical_fragment>\n${HAIR_ALONG_GLSL}`],
			[IBL_LINE, SPECULAR_ONLY_IBL]
		);
		// The game lights hair a little differently where a lamp casts shadows.
		shader.fragmentShader = patchChunk(
			shader.fragmentShader,
			'lights_fragment_begin',
			SPOT_LINE,
			`${SPOT_LINE}\nhairShadowed = UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS;`
		);
	};
	const layer = (params: THREE.MeshPhysicalMaterialParameters) => {
		const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 1, side: THREE.DoubleSide, alphaMap, ...params });
		m.userData.noShadow = true;
		// WebGL keeps the last default set, and a decal's is white.
		Object.assign(m, { defaultAttributeValues: { scColor: [0, 1, 1, 1], scAlong: [0, 0, 0] } });
		m.onBeforeCompile = compile;
		m.customProgramCacheKey = () => `hair-${coat}-${!!idMap}`;
		return m;
	};
	if (coat) {
		const m = layer({});
		overlay(m);
		m.userData.onSkin = true;
		return m;
	}
	const solid = layer({ alphaTest: 0.6, alphaToCoverage: true });
	solid.defines = { ...solid.defines, SC_SOLID: '' };
	softEdges.set(solid, layer({ alphaTest: 0.02, transparent: true, depthWrite: false }));
	hairCasters.set(solid, hairCaster());
	return solid;
}

/** What draws a hair's shadow, by its material. For hair on the head: lashes and brows lie too close. */
export const hairCasters = new WeakMap<THREE.Material, THREE.MeshDepthMaterial>();

/** Strands into a shadow map, as many of their points as their opacity: between them light comes through. */
function hairCaster(): THREE.MeshDepthMaterial {
	const m = new THREE.MeshDepthMaterial();
	m.customProgramCacheKey = () => 'hair-caster';
	m.onBeforeCompile = (shader) => {
		shader.fragmentShader = swap(
			shader.fragmentShader,
			['#include <alphamap_fragment>', 'diffuseColor.a = pow( texture2D( alphaMap, vAlphaMapUv ).r, 2.0 / 3.0 );'],
			['#include <alphatest_fragment>', 'if ( diffuseColor.a < fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) ) discard;']
		);
	};
	return m;
}
