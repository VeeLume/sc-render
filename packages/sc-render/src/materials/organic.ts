// Organic: Rocks and crystals: TexSlot10 albedo (else TexSlot3 diffuse),
// TexSlot2 ddna; TransmittanceColor glows through when
// TRANSMITTANCE_LIGHTING is on (a stand-in for the game's
// light transmission). Its detail layers are not modelled.
import * as THREE from 'three';
import type { Library } from '../library';
import type { SubMaterialInfo } from '../types';
import { IBL_LINE, SPECULAR_ONLY_IBL, withF0, swap } from './patch';
import { valuesOf, slot, isNormal, hasGloss, color } from './values';

export async function organic(lib: Library, s: SubMaterialInfo): Promise<THREE.Material> {
	const albedo = slot(s, 'TexSlot10') ?? slot(s, 'TexSlot3');
	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), metalness: 0, roughness: 1 });
	const nrm = slot(s, 'TexSlot2')?.file;
	const bumps = nrm && isNormal(nrm) ? nrm : undefined;
	[m.map, m.normalMap, m.roughnessMap] = await Promise.all([
		albedo ? lib.texture(albedo.file, 'color') : null,
		bumps ? lib.texture(bumps, 'normal') : null,
		bumps && hasGloss(bumps) ? lib.texture(bumps, 'gloss') : null
	]);
	const { has, rgb } = valuesOf(s);
	const through = has('TRANSMITTANCE_LIGHTING') ? rgb('TransmittanceColor') : null;
	if (through) m.emissive = through.multiplyScalar(0.35);
	const f0 = color(s.specular);
	const glossMul = s.shininess / 255;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, { uF0: { value: f0 }, uGlossMul: { value: glossMul } });
		shader.fragmentShader = withF0(
			swap(
				shader.fragmentShader,
				['#include <common>', '#include <common>\nuniform vec3 uF0;\nuniform float uGlossMul;'],
				['#include <roughnessmap_fragment>', m.roughnessMap
						? 'float roughnessFactor = 1.0 - texture2D( roughnessMap, vRoughnessMapUv ).g * uGlossMul;'
						: 'float roughnessFactor = 1.0 - uGlossMul;'],
				[IBL_LINE, SPECULAR_ONLY_IBL]
			),
			'uF0'
		);
	};
	return m;
}
