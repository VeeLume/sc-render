// What lies on another surface: decals, lashes, the shade under hair.
import * as THREE from 'three';
import { swap } from './patch';

/** Blend `m` over the surface it lies on. */
export function overlay(m: THREE.Material) {
	m.transparent = true;
	m.depthWrite = false;
	liftOff(m);
}

/** A decal's mesh lies exactly on its host's: pull it towards the camera. */
export function liftOff(m: THREE.Material) {
	m.polygonOffset = true;
	m.polygonOffsetFactor = -1;
	m.polygonOffsetUnits = -4;
}

/**
 * A decal whose DecalDiffuseOpacity is below 1 changes the surface's normal
 * and shine more than its colour: panel lines, rivets. The game writes it
 * into the G-buffer; here it is lit twice, with its own normal and with the
 * flat one, and the surface below takes the difference: darker where the
 * relief turns away from the light, a highlight where it turns towards it.
 * A relief brighter than the flat surface is not modelled, nor is a specular
 * colour of its own.
 */
export function reliefBlending(m: THREE.Material) {
	m.blending = THREE.CustomBlending;
	m.blendSrc = THREE.OneFactor;
	m.blendDst = THREE.SrcAlphaFactor;
	m.blendSrcAlpha = THREE.ZeroFactor;
	m.blendDstAlpha = THREE.OneFactor;
}

/** The shader for `reliefBlending`: `diffuseColor.a` is the decal's coverage, `colour` how much its colour shows. */
export function withRelief(fragmentShader: string, colour: string): string {
	return swap(
		fragmentShader,
		['#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
vec3 flatNormal, flatIrradiance, bumpIrradiance;
ReflectedLight flatLight;
void directTwice( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	flatIrradiance += saturate( dot( flatNormal, directLight.direction ) ) * directLight.color;
	bumpIrradiance += saturate( dot( geometryNormal, directLight.direction ) ) * directLight.color;
	RE_Direct_Physical( directLight, geometryPosition, flatNormal, geometryViewDir, geometryClearcoatNormal, material, flatLight );
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
}
#undef RE_Direct
#define RE_Direct directTwice`],
		['#include <lights_fragment_begin>', `flatNormal = nonPerturbedNormal;
flatIrradiance = bumpIrradiance = vec3( 0.0 );
flatLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
#include <lights_fragment_begin>`],
		['#include <dithering_fragment>', `vec3 around = ambientLightColor + iblIrradiance + 1e-4;
float shade = min( luminance( bumpIrradiance + around ) / luminance( flatIrradiance + around ), 1.0 );
vec3 shine = max( reflectedLight.directSpecular - flatLight.directSpecular, 0.0 );
#ifdef TONE_MAPPING
shine = toneMapping( shine );
#endif
shine = linearToOutputTexel( vec4( shine, 1.0 ) ).rgb;
// Blending adds encoded values, so a faint shine would come out strong: what
// it adds to a mid-grey surface instead.
shine = sqrt( 0.1225 + shine * shine ) - 0.35;
float colourAlpha = diffuseColor.a * min( ${colour}, 1.0 );
gl_FragColor = vec4( mix( shine * diffuseColor.a, gl_FragColor.rgb, colourAlpha ), ( 1.0 - colourAlpha ) * mix( 1.0, pow( shade, 1.0 / 2.2 ), diffuseColor.a ) );`]
	);
}
