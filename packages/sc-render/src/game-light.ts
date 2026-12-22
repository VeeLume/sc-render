// The game's own light: how a placed light falls off, how a frame is exposed
// and the curve that maps it to the display. Rules from StarBreaker's reading
// of the shader cache and of two frame captures. The inventory cell does not
// use this unless asked to; scenes built from the game's locations do.
//
//   Falloff   intensity / max(d, bulb)^2, times saturate((1 - d / range) / 0.2)^2.
//   Exposure  the frame's mean log luminance to middle grey, held darker the
//             darker the scene is.
//   Curve     the brightest channel is linear to 0.5 and rolls off to 1;
//             bright colours fade to white.
//
// Not modelled: the incident half of the game's meter, light clip boxes, and
// the dimming of lamps within a few metres of the camera.
import * as THREE from 'three';

function patch(chunk: 'lights_pars_begin' | 'tonemapping_pars_fragment', line: string, by: string) {
	if (!THREE.ShaderChunk[chunk].includes(line)) console.warn(`three changed ${chunk}: patch not applied`);
	THREE.ShaderChunk[chunk] = THREE.ShaderChunk[chunk].replace(line, by);
}

// A negative decay marks a game light and carries its bulb radius; three's
// own lights never have one, so they keep three's falloff.
patch(
	'lights_pars_begin',
	'float distanceFalloff = 1.0 / max( pow( lightDistance, decayExponent ), 0.01 );',
	`if ( decayExponent < 0.0 ) {
		float scFade = saturate( ( 1.0 - lightDistance / cutoffDistance ) * 5.0 );
		return pow2( scFade / max( lightDistance, - decayExponent ) );
	}
	float distanceFalloff = 1.0 / max( pow( lightDistance, decayExponent ), 0.01 );`
);

patch(
	'tonemapping_pars_fragment',
	'vec3 CustomToneMapping( vec3 color ) { return color; }',
	`vec3 CustomToneMapping( vec3 color ) {
	color = max( color * toneMappingExposure, vec3( 0.0 ) );
	float peak = max( max( color.r, color.g ), max( color.b, 1e-6 ) );
	vec3 ratio = color / peak;
	float mapped = peak < 0.5 ? peak : 1.0 - 0.5 * exp( 1.0 - 2.0 * peak );
	vec3 fade = vec3( 3.0 );
	fade.rg = mix( fade.rg, vec2( 2.0, 2.2 ), saturate( max( ratio.r, ratio.g ) - 3.0 * ratio.b ) );
	fade.rg = mix( fade.rg, vec2( 5.0, 2.0 ), saturate( ratio.b - max( 3.0 * ratio.r, ratio.g ) ) );
	float mean = ( color.r + color.g + color.b ) / 3.0;
	return saturate( mapped * mix( ratio, vec3( 1.0 ), pow( vec3( mean / ( 0.8 + mean ) ), fade ) ) );
}`
);

/** Set as `renderer.toneMapping`, with the exposure in `toneMappingExposure`. */
export const GAME_TONE_MAPPING = THREE.CustomToneMapping;

export interface GameLight {
	color: THREE.Color;
	intensity: number;
	/** Metres; nothing is lit beyond it. */
	range: number;
	/** Within this distance the light gets no stronger. */
	bulbRadius: number;
	/** Half the cone's angle in radians. */
	reach: number;
}

/** A light that falls off as the game's does, for the caller to aim by its `target`. */
export function gameLight(l: GameLight): THREE.SpotLight {
	// The game leaves the 1/pi out of its diffuse term.
	return new THREE.SpotLight(l.color, l.intensity * Math.PI, l.range, l.reach, 0, -Math.max(l.bulbRadius, 0.002));
}

/** Stops the game adds to a scene of this exposure value: it keeps dark scenes dark. */
function compensation(ev: number): number {
	const [slope, offset] = ev < 4 ? [0.2, -4.5] : ev < 8 ? [0.675, -6.4] : [0.375, -4];
	return slope * ev + offset;
}

/**
 * The game's exposure for a frame of linear RGBA texels. With `incident`, the
 * light on the subject (what white would reflect), its reading of a grey card
 * there counts as half, as the game's does. The game also keeps that within a
 * stop of the frame's own reading; left out, since a lone ship in a dark sky
 * would be blown out.
 */
export function exposureOf(texels: ArrayLike<number>, incident?: number): number {
	const logs: number[] = [];
	for (let i = 0; i < texels.length; i += 4) {
		const lum = 0.2126 * texels[i] + 0.7152 * texels[i + 1] + 0.0722 * texels[i + 2];
		logs.push(Math.min(16, Math.max(-14, Math.log2(Math.max(lum, 1e-9)))));
	}
	if (!logs.length) return 1;
	logs.sort((a, b) => a - b);
	const drop = Math.round(logs.length * 0.01);
	const kept = logs.slice(drop, logs.length - drop);
	const frame = kept.reduce((sum, v) => sum + v, 0) / kept.length;
	const mean = incident ? (frame + Math.log2(0.18 * incident)) / 2 : frame;
	const ev = mean + 3 + Math.log2(1000);
	return Math.min(20, Math.max(1e-4, 0.18 / 2 ** (mean - compensation(ev))));
}

/** Meter `scene` through `camera`: one small linear render, read back. `incident` as in `exposureOf`. */
export function meter(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, incident?: number): number {
	const width = 96;
	const height = 54;
	const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
	const before = renderer.getRenderTarget();
	// Rendering to a target applies neither the curve nor the exposure.
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
	const texels = new Float32Array(width * height * 4);
	renderer.readRenderTargetPixels(target, 0, 0, width, height, texels);
	renderer.setRenderTarget(before);
	target.dispose();
	return exposureOf(texels, incident);
}
