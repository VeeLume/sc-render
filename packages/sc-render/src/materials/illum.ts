// Illum: TexSlot1 diffuse, TexSlot2 normal (+ gloss in `_ddna`),
// TexSlot4 specular map, Specular = F0, Shininess / 255
// scales gloss. Rules from the game's own shader source:
// - BLENDLAYER: a second surface (TexSlot9 diffuse, 3 ddna,
//   10 specular, the BlendLayer2* parameters) over the
//   first by (vertex alpha x TexSlot12 x (1 + BlendFactor))
//   ^ BlendFalloff. On ships the first is the bare, worn
//   surface and the second its paint. Such a material is
//   never a decal. Without a mask only the first is drawn
//   (what the game binds there is unknown).
// - DETAIL_MAPPING: TexSlot6, and 13 for the second
//   surface, tiled by their own texture modifiers: R scales
//   colour and B gloss by 1 + (2v - 1) x strength, G and A
//   add a normal. ALPHAMASK_DETAILMAP fades it by alpha.
// - VERTCOLORS multiplies the colour (blue alone with a
//   damage map) and, without a blend layer, the opacity.
// - DECAL: coverage (alpha x TexSlot12 with
//   DECAL_OPACITY_MAP) shaped as MeshDecal's below.
// Glow, tint gradients, parallax and damage are not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { SubMaterialInfo } from '../types';
import { overlay, reliefBlending, withRelief } from './overlay';
import { IBL_LINE, MAP_N_LINE, NORMAL_GLSL, SHAPED_ALPHA_GLSL, SPECULAR_ONLY_IBL, patchChunk, withF0, swap } from './patch';
import { valuesOf, slot, isNormal, hasGloss, color, WHITE, FLAT_GLOSS, grey } from './values';

/** One of an Illum material's two surfaces: its own, or the blend layer's. */
interface IllumLayer {
	diff: THREE.Texture | null;
	normalGloss: THREE.Texture | null;
	spec: THREE.Texture | null;
	detail: THREE.Texture | null;
	color: THREE.Color;
	f0: THREE.Color;
	gloss: number;
	tiling: number;
	detailTiling: THREE.Vector2;
	/** Strengths: x colour, y normal, z gloss. */
	detailAmount: THREE.Vector3;
}

export async function illum(lib: Library, s: SubMaterialInfo): Promise<THREE.Material> {
	const { has, num, rgb, file } = valuesOf(s);
	const picture = async (name: string) => {
		const path = file(name);
		return path && !isNormal(path) ? lib.texture(path, 'color') : null;
	};
	const normalGloss = async (name: string) => {
		const path = file(name);
		return path && isNormal(path) ? lib.texture(path, 'normal_gloss') : null;
	};
	const glossy = (name: string) => hasGloss(slot(s, name)?.file ?? '');
	const detailTiling = (name: string) => new THREE.Vector2(...(slot(s, name)?.tiling ?? [1, 1]));

	const detailed = has('DETAIL_MAPPING');
	const mask = has('BLENDLAYER') ? await picture('TexSlot12') : null;
	// A blend layer is never a decal, whatever the material says.
	const decal = has('DECAL') && !has('BLENDLAYER');
	const decalMap = decal && has('DECAL_OPACITY_MAP') ? await picture('TexSlot12') : null;

	const [diff, ng, spec, detail] = await Promise.all([
		picture('TexSlot1'),
		normalGloss('TexSlot2'),
		has('SPECULAR_MAP') ? picture('TexSlot4') : null,
		detailed ? picture('TexSlot6') : null
	]);
	const layers: IllumLayer[] = [
		{
			diff,
			normalGloss: ng,
			spec,
			detail,
			color: color(s.diffuse),
			f0: color(s.specular),
			gloss: s.shininess / 255,
			tiling: 1,
			detailTiling: detailTiling('TexSlot6'),
			detailAmount: new THREE.Vector3(num('DetailDiffuseScale', 0.5), num('DetailBumpScale', 0.5), num('DetailGlossScale', 0.5))
		}
	];
	if (mask) {
		const [diff2, ng2, spec2, detail2] = await Promise.all([
			picture('TexSlot9'),
			normalGloss('TexSlot3'),
			picture('TexSlot10'),
			detailed ? picture('TexSlot13') : null
		]);
		layers.push({
			diff: diff2,
			normalGloss: ng2,
			spec: spec2,
			detail: detail2,
			color: rgb('BlendLayer2DiffuseColor') ?? grey(1),
			f0: rgb('BlendLayer2SpecularColor') ?? grey(1),
			gloss: num('BlendLayer2Glossiness', 10) / 255,
			tiling: num('BlendLayer2Tiling', 1),
			detailTiling: detailTiling('TexSlot13'),
			detailAmount: new THREE.Vector3(num('BlendDetailDiffuseScale', 0.5), num('BlendDetailBumpScale', 0.5), num('BlendDetailGlossScale', 0.5))
		});
	}

	const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 1, side: THREE.FrontSide });
	// A mesh without vertex colours reads white.
	Object.assign(m, { defaultAttributeValues: { scColor: [1, 1, 1, 1] } });
	m.map = diff ?? WHITE;
	if (s.linked_glow) {
		// Dark until a stage's lamp drives it.
		m.emissiveMap = m.map;
		m.userData.linkedGlow = s.linked_glow;
	}
	const bumpy = layers.some((l) => l.normalGloss || l.detail);
	if (bumpy) m.normalMap = ng ?? FLAT_GLOSS;
	if (decal) overlay(m);
	const engraved = decal && bumpy && num('DecalDiffuseOpacity', 1) < 1;
	if (engraved) reliefBlending(m);
	if (s.alpha_test > 0) m.alphaTest = s.alpha_test;
	if (s.opacity < 1) {
		m.transparent = true;
		m.opacity = s.opacity;
	}

	const swaying = ['TRANSMITTANCE_LIGHTING', 'WIND_BENDING_MAIN', 'WIND_BENDING_DETAIL', 'OCEAN_SWAY'].some(has);
	/** What the vertex colour multiplies the colour with. */
	const vertexTint = has('VERTCOLORS') ? (swaying ? 'aaa' : has('USE_DAMAGE_MAP') ? 'bbb' : 'rgb') : '';
	const defines = [
		...layers.flatMap((l, i) => [
			l.diff ? `SC_DIFF${i}` : '',
			l.normalGloss ? `SC_NORMAL${i}` : '',
			l.normalGloss && glossy(i ? 'TexSlot3' : 'TexSlot2') ? `SC_GLOSS${i}` : '',
			l.spec ? `SC_SPEC${i}` : '',
			l.detail ? `SC_DETAIL${i}` : ''
		]),
		mask ? 'SC_LAYER' : '',
		mask && vertexTint && swaying ? 'SC_LAYER_HIDDEN' : '',
		has('ALPHAMASK_DETAILMAP') ? 'SC_DETAIL_MASKED' : '',
		vertexTint ? `SC_VERTEX_TINT ${vertexTint}` : '',
		vertexTint && !has('BLENDLAYER') ? 'SC_VERTEX_ALPHA' : '',
		decal ? 'SC_DECAL' : '',
		decalMap ? 'SC_DECAL_MAP' : '',
		engraved ? 'SC_ENGRAVED' : ''
	].filter(Boolean);
	m.customProgramCacheKey = () => `illum-${defines.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, {
			...Object.fromEntries(
				layers.flatMap((l, i) => [
					[`uColor${i}`, { value: l.color }],
					[`uF0${i}`, { value: l.f0 }],
					[`uGloss${i}`, { value: l.gloss }],
					[`uTile${i}`, { value: l.tiling }],
					[`uSpec${i}`, { value: l.spec }],
					[`uDetail${i}`, { value: l.detail }],
					[`uDetailTile${i}`, { value: l.detailTiling }],
					[`uDetailAmount${i}`, { value: l.detailAmount }]
				])
			),
			uDiff1: { value: layers[1]?.diff },
			uNormal1: { value: layers[1]?.normalGloss },
			uMask: { value: mask },
			// Factor, falloff, mask tiling: a new ship's, without wear.
			uBlend: { value: new THREE.Vector3(num('BlendFactor', 15), num('BlendFalloff', 0.1), num('BlendMaskTiling', 1)) },
			uDecalMap: { value: decalMap },
			// Multiplier, falloff, opacity of the colour.
			uDecal: { value: new THREE.Vector3(num('DecalAlphaMult', 1), num('DecalFalloff', 1), num('DecalDiffuseOpacity', 1)) }
		});
		shader.vertexShader = swap(
			shader.vertexShader,
			['#include <common>', '#include <common>\nattribute vec4 scColor;\nvarying vec4 vScColor;'],
			['#include <uv_vertex>', '#include <uv_vertex>\nvScColor = scColor;']
		);
		const layerUniforms = (i: number) => `uniform vec3 uColor${i}, uF0${i}, uDetailAmount${i};
uniform float uGloss${i}, uTile${i};
uniform vec2 uDetailTile${i};
#ifdef SC_SPEC${i}
uniform sampler2D uSpec${i};
#endif
#ifdef SC_DETAIL${i}
uniform sampler2D uDetail${i};
#endif`;
		/** One layer's values into the `IllumValues` called `v`. */
		const readLayer = (i: number, v: string, diff: string, normal: string) => `vec2 uv${i} = vMapUv * uTile${i};
IllumValues ${v} = IllumValues( vec4( uColor${i}, 1.0 ), uF0${i}, uGloss${i}, vec2( 0.0 ) );
#ifdef SC_DIFF${i}
${v}.color *= texture2D( ${diff}, uv${i} );
#endif
#ifdef SC_SPEC${i}
${v}.f0 *= texture2D( uSpec${i}, uv${i} ).rgb;
#endif
#ifdef SC_NORMAL${i}
vec3 ng${i} = texture2D( ${normal}, uv${i} ).rgb;
${v}.normal = ng${i}.rg * 2.0 - 1.0;
#ifdef SC_GLOSS${i}
${v}.gloss *= ng${i}.b;
#endif
#endif
#ifdef SC_DETAIL${i}
addDetail( ${v}, texture2D( uDetail${i}, vMapUv * uDetailTile${i} ), uDetailAmount${i} );
#endif`;
		shader.fragmentShader = swap(
			shader.fragmentShader,
			['#include <common>', `#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}${layerUniforms(0)}
#ifdef SC_LAYER
${layerUniforms(1)}
uniform sampler2D uDiff1, uNormal1, uMask;
uniform vec3 uBlend;
#endif
#ifdef SC_DECAL
uniform vec3 uDecal;
uniform sampler2D uDecalMap;
#endif
varying vec4 vScColor;
struct IllumValues {
	vec4 color;
	vec3 f0;
	float gloss;
	vec2 normal;
};
IllumValues surf;${NORMAL_GLSL}${SHAPED_ALPHA_GLSL}
void addDetail( inout IllumValues v, vec4 texel, vec3 amount ) {
	vec4 d = texel * 2.0 - 1.0;
#ifdef SC_DETAIL_MASKED
	d *= v.color.a;
#endif
	v.color.rgb = max( v.color.rgb * ( 1.0 + d.r * amount.x ), 0.0 );
	v.gloss = clamp( v.gloss * ( 1.0 + d.b * amount.z ), 0.0, 1.0 );
	v.normal = addNormal( unitNormal( v.normal ), unitNormal( d.ga * amount.y ) ).xy;
}`],
			['#include <map_fragment>', `${readLayer(0, 'first', 'map', 'normalMap')}
surf = first;
#if defined( SC_LAYER ) && ! defined( SC_LAYER_HIDDEN )
${readLayer(1, 'second', 'uDiff1', 'uNormal1')}
float layerMask = vScColor.a * texture2D( uMask, vMapUv * uBlend.z ).r * ( 1.0 + uBlend.x );
float layered = layerMask > 0.0 ? min( pow( layerMask, max( uBlend.y, 1e-5 ) ), 1.0 ) : 0.0;
surf.color.rgb = mix( surf.color.rgb, second.color.rgb, layered );
#ifndef OPAQUE
surf.color.a = mix( surf.color.a, second.color.a, layered );
#endif
surf.f0 = mix( surf.f0, second.f0, layered );
surf.gloss = mix( surf.gloss, second.gloss, layered );
surf.normal = mix( surf.normal, second.normal, layered );
#endif
#ifdef SC_VERTEX_TINT
surf.color.rgb *= vScColor.SC_VERTEX_TINT;
#endif
#ifdef SC_DECAL
#ifdef SC_DECAL_MAP
surf.color.a *= texture2D( uDecalMap, vMapUv ).r;
#endif
surf.color.a = shapedAlpha( surf.color.a, uDecal.x, uDecal.y );
#endif
#ifdef USE_ALPHATEST
if ( surf.color.a < alphaTest ) discard;
#endif
#ifdef SC_VERTEX_ALPHA
surf.color.a *= vScColor.a;
#endif
#if defined( SC_DECAL ) && ! defined( SC_ENGRAVED )
surf.color.a *= min( uDecal.z, 1.0 );
#endif
diffuseColor *= surf.color;`],
			// Done above, before the opacity that only fades.
			['#include <alphatest_fragment>', ''],
			['#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - surf.gloss;'],
			[IBL_LINE, SPECULAR_ONLY_IBL]
		);
		if (bumpy) {
			shader.fragmentShader = patchChunk(
				shader.fragmentShader,
				'normal_fragment_maps',
				MAP_N_LINE,
				'vec3 mapN = unitNormal( surf.normal );'
			);
		}
		shader.fragmentShader = withF0(shader.fragmentShader, 'surf.f0');
		if (engraved) shader.fragmentShader = withRelief(shader.fragmentShader, 'uDecal.z');
	};
	return m;
}
