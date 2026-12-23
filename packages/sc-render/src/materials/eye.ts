// Eye: The eyeball: IrisColor over TexSlot1, whose alpha is the
// iris. EYE_SPECULAR_OVERLAY is a wet film that only adds
// its highlight. EYE_AO_OVERLAY is the lids' shade: the game
// skips it for its screen-space occlusion, which this
// renderer has not, so here it is drawn. The cornea's
// refraction is not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { PartLook, SubMaterialInfo } from '../types';
import { overlay } from './overlay';
import { IBL_LINE, SPECULAR_ONLY_IBL, withF0, swap } from './patch';
import { valuesOf, isNormal, color, grey } from './values';

/** An eyeball, or one of the thin sheets in front of it. */
export async function eye(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material> {
	const v = valuesOf(s, look);
	const normalFile = v.file('TexSlot2');
	const normal = normalFile && isNormal(normalFile) ? await lib.texture(normalFile, 'normal') : null;
	if (s.features.includes('EYE_SPECULAR_OVERLAY')) {
		// Black adds nothing but the highlight.
		const film = new THREE.MeshPhysicalMaterial({ color: 0, metalness: 0, roughness: 0.15, ior: 1.61 });
		film.normalMap = normal;
		film.onBeforeCompile = (shader) => {
			shader.fragmentShader = swap(shader.fragmentShader, [IBL_LINE, SPECULAR_ONLY_IBL]);
		};
		overlay(film);
		film.userData.onSkin = true;
		film.blending = THREE.AdditiveBlending;
		film.userData.noShadow = true;
		return film;
	}
	const file = v.file('TexSlot1');
	const map = file ? await lib.texture(file, 'color') : null;
	if (s.features.includes('EYE_AO_OVERLAY')) {
		const shade = new THREE.MeshBasicMaterial({ color: color(s.diffuse), map });
		shade.userData.noShadow = true;
		overlay(shade);
		shade.userData.onSkin = true;
		return shade;
	}
	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), metalness: 0, roughness: 1 - v.num('CorneaSmoothness', s.shininess / 255) });
	m.userData.noShadow = true;
	m.map = map;
	if (s.features.includes('EYE_CARUNCLE_BLEND_OVERLAY')) {
		m.opacity = s.opacity;
		overlay(m);
		m.userData.onSkin = true;
		return m;
	}
	const iris = v.rgb('IrisColor');
	const f0 = color(s.specular);
	m.normalMap = normal;
	m.onBeforeCompile = (shader) => {
		shader.uniforms.uIris = { value: iris ?? grey(0.5) };
		shader.uniforms.uEyeF0 = { value: f0 };
		shader.fragmentShader = withF0(
			swap(
				shader.fragmentShader,
				['#include <common>', '#include <common>\nuniform vec3 uIris, uEyeF0;'],
				['#include <map_fragment>', `#ifdef USE_MAP
vec4 eyeTex = texture2D( map, vMapUv );
diffuseColor.rgb *= mix( clamp( 2.0 * uIris * eyeTex.rgb, 0.0, 1.0 ), eyeTex.rgb, pow( 1.0 - eyeTex.a, 8.0 ) );
#endif`],
				[IBL_LINE, SPECULAR_ONLY_IBL]
			),
			'uEyeF0'
		);
	};
	return m;
}
