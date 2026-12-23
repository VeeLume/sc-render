// GlassPBR: Diffuse is the glass tint (1 = clear, 0.05 = a dark visor;
// Opacity stays 1 and is not transparency), Specular = F0,
// Shininess / 255 = gloss, TexSlot2 normal. Drawn as a
// transparent layer whose opacity grows as the tint darkens;
// it casts no shadow. Thin film, dirt and glare not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { SubMaterialInfo } from '../types';
import { GLASS_IBL, IBL_LINE, withF0, swap } from './patch';
import { slot, isNormal, color } from './values';

export async function glass(lib: Library, s: SubMaterialInfo): Promise<THREE.Material> {
	const tint = color(s.diffuse);
	const luminance = 0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b;
	const m = new THREE.MeshPhysicalMaterial({
		color: tint,
		metalness: 0,
		roughness: 1 - s.shininess / 255,
		transparent: true,
		opacity: 0.15 + 0.75 * (1 - Math.min(luminance, 1)),
		depthWrite: false
	});
	const nrm = slot(s, 'TexSlot2');
	if (nrm && isNormal(nrm.file)) {
		m.normalMap = await lib.texture(nrm.file, 'normal');
	}
	const f0 = color(s.specular);
	m.onBeforeCompile = (shader) => {
		shader.uniforms.uF0 = { value: f0 };
		shader.fragmentShader = withF0(
			swap(
				shader.fragmentShader,
				['#include <common>', '#include <common>\nuniform vec3 uF0;'],
				[IBL_LINE, GLASS_IBL]
			),
			'uF0'
		);
	};
	m.userData.noShadow = true;
	return m;
}
