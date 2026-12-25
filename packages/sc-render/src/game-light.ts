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
// Not modelled: the incident half of the game's meter, and the dimming of lamps
// within a few metres of the camera.
import * as THREE from 'three';

type Chunk = 'lights_pars_begin' | 'lights_fragment_begin' | 'shadowmap_pars_fragment' | 'tonemapping_pars_fragment';

function patch(chunk: Chunk, line: string, by: string) {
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

// A lamp has a size: its highlight on a surface is at least as wide as the lamp
// looks from there (Karis's widening for sphere lights). And its light may stay
// in a box (`clipLight`).
patch(
	'lights_pars_begin',
	'#if NUM_SPOT_LIGHTS > 0',
	`uniform mat4 scClip;
uniform vec3 scClipFrom, scClipTo;
float scInClip( vec3 at ) {
	if ( scClip[ 3 ].w == 0.0 ) return 1.0;
	vec3 inside = ( scClip * vec4( at, 1.0 ) ).xyz;
	vec3 fade = saturate( inside / scClipFrom ) * saturate( ( 1.0 - inside ) / ( 1.0 - scClipTo ) );
	return pow2( fade.x * fade.y * fade.z );
}
#if NUM_SPOT_LIGHTS > 0`
);
patch(
	'lights_fragment_begin',
	'IncidentLight directLight;',
	`IncidentLight directLight;
#ifdef STANDARD
	float scRoughness = material.roughness;
	float scAway;
	// Bumps finer than a pixel sparkle: where the surface turns much from one to
	// the next, its highlights are wider instead (Tokuyoshi and Kaplanyan). The
	// game smooths them over several frames.
	vec3 scTurnX = dFdx( geometryNormal );
	vec3 scTurnY = dFdy( geometryNormal );
	float scSmoothed = sqrt( sqrt( min( 1.0, pow4( scRoughness ) + min( 0.5 * ( dot( scTurnX, scTurnX ) + dot( scTurnY, scTurnY ) ), 0.18 ) ) ) );
#endif`
);
for (const [kind, light] of [
	['POINT', 'pointLight'],
	['SPOT', 'spotLight']
]) {
	const start = `#if ( NUM_${kind}_LIGHTS > 0 )`;
	const [before, loop] = THREE.ShaderChunk.lights_fragment_begin.split(start);
	const info = `get${light[0].toUpperCase()}${light.slice(1)}Info( ${light}, geometryPosition, directLight );`;
	const call = /RE_Direct\([^;]*;/;
	if (!loop?.includes(info) || !call.test(loop)) {
		console.warn('three changed lights_fragment_begin: patch not applied');
		continue;
	}
	const sized = `${info}
		${kind === 'SPOT' ? 'directLight.color *= scInClip( geometryPosition );' : ''}
		#ifdef STANDARD
			scAway = length( ${light}.position - geometryPosition );
			if ( ${light}.decay < 0.0 ) {
				material.roughness = scSmoothed;
				if ( - ${light}.decay < scAway )
					material.roughness = sqrt( min( 1.0, scSmoothed * scSmoothed - ${light}.decay / ( 3.0 * scAway ) ) );
			}
		#endif`;
	THREE.ShaderChunk.lights_fragment_begin =
		before + start + loop.replace(info, sized).replace(call, (line) => `${line}\n#ifdef STANDARD\nmaterial.roughness = scRoughness;\n#endif`);
}

// Typed arrays, since three gives every material its own copy of anything else.
const clip = { box: new Float32Array(16), from: new Float32Array(3), to: new Float32Array(3) };
Object.assign(THREE.ShaderLib.physical.uniforms, { scClip: { value: clip.box }, scClipFrom: { value: clip.from }, scClipTo: { value: clip.to } });

export interface LightBox {
	/** The scene to the box's own frame, 0 to 1 in each direction. */
	toBox: THREE.Matrix4;
	/** The light is whole between these. */
	from: number[];
	to: number[];
}

/** From now on spot lights shine only in `box`, seen through `camera`; `null` for everywhere. */
export function clipLight(box: LightBox | null, camera: THREE.Camera) {
	if (!box) return void clip.box.fill(0);
	camera.updateWorldMatrix(true, false);
	clip.box.set(new THREE.Matrix4().multiplyMatrices(box.toBox, camera.matrixWorld).elements);
	clip.from.set(box.from);
	clip.to.set(box.to);
}

// A negative shadow radius marks a lamp whose shadow softens with the distance
// from what casts it (`softShadow`); it needs the plain depths a
// `BasicShadowMap` keeps. First how near the casters are, looking only at what
// is inside the cone to the lamp, then as many samples as wide as that makes it.
patch(
	'shadowmap_pars_fragment',
	'float depth = texture2D( shadowMap, shadowCoord.xy ).r;',
	`if ( shadowRadius < 0.0 ) {
		float spread = - shadowRadius;
		float turn = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;
		float reach = min( 0.12, spread * shadowCoord.z );
		float casters = 0.0;
		float found = 0.0;
		for ( int i = 0; i < 20; i ++ ) {
			// Densest in the middle: what stands on a surface is hardly nearer than it.
			float away = reach * pow( ( float( i ) + 0.5 ) / 20.0, 3.0 );
			float a = float( i ) * 2.3999632 + turn;
			float z = texture2D( shadowMap, shadowCoord.xy + away * vec2( cos( a ), sin( a ) ) ).r;
			if ( z < shadowCoord.z - away / spread ) { casters += z; found += 1.0; }
		}
		if ( found < 0.5 ) return 1.0;
		float width = clamp( spread * ( shadowCoord.z - casters / found ), 2.5 / shadowMapSize.x, reach );
		float lit = 0.0;
		for ( int i = 0; i < 32; i ++ ) {
			float away = width * sqrt( ( float( i ) + 0.5 ) / 32.0 );
			float a = float( i ) * 2.3999632 + turn;
			lit += step( shadowCoord.z - 0.5 * away / spread, texture2D( shadowMap, shadowCoord.xy + away * vec2( cos( a ), sin( a ) ) ).r );
		}
		return mix( 1.0, lit / 32.0, shadowIntensity );
	}
	float depth = texture2D( shadowMap, shadowCoord.xy ).r;`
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
	/** The lamp's size. Within it the light gets no stronger, and its highlights are as wide. */
	bulbRadius: number;
	/** Half the cone's angle in radians. */
	reach: number;
}

/** A light that falls off as the game's does, for the caller to aim by its `target`. */
export function gameLight(l: GameLight): THREE.SpotLight {
	// The game leaves the 1/pi out of its diffuse term.
	return new THREE.SpotLight(l.color, l.intensity * Math.PI, l.range, l.reach, 0, -Math.max(l.bulbRadius, 0.002));
}

/** Make `light`'s shadow as soft as a lamp of `size` makes it. Set its near plane first. */
export function softShadow(light: THREE.SpotLight, size: number) {
	const { near } = light.shadow.camera;
	light.shadow.radius = (-size * (1 - near / light.distance)) / (2 * near * Math.tan(light.angle));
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
 * would be blown out. `Infinity` is a dark room lit by lamps: there it stops at
 * that limit (both of StarBreaker's captures, and the character creator).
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
	const mean = incident === Infinity ? frame + 1 : incident ? (frame + Math.log2(0.18 * incident)) / 2 : frame;
	const ev = mean + 3 + Math.log2(1000);
	return Math.min(20, Math.max(1e-4, 0.18 / 2 ** (mean - compensation(ev))));
}

/** Meter `scene` through `camera`: one small linear render, read back. `incident` as in `exposureOf`; `draw` for a scene that is not drawn in one go. */
export function meter(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, incident?: number, draw?: (target: THREE.WebGLRenderTarget) => void): number {
	const width = 96;
	const height = 54;
	const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
	const before = renderer.getRenderTarget();
	// Rendering to a target applies neither the curve nor the exposure.
	if (draw) draw(target);
	else {
		renderer.setRenderTarget(target);
		// Its shaders are not the canvas's: compile them side by side.
		renderer.compile(scene, camera);
		renderer.render(scene, camera);
	}
	const texels = new Float32Array(width * height * 4);
	renderer.readRenderTargetPixels(target, 0, 0, width, height, texels);
	renderer.setRenderTarget(before);
	target.dispose();
	return exposureOf(texels, incident);
}
