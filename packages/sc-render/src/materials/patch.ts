// Changes to three's shaders that every family shares.
import * as THREE from 'three';

/**
 * CryEngine's specular/gloss workflow: diffuse at full strength, `Specular`
 * is F0. Patch three's physical shader so F0 is that colour (times the
 * optional specular map) instead of the IOR-derived 0.04; metalness stays 0.
 */
const F0_LINE =
	'material.specularColor = min( pow2( ( material.ior - 1.0 ) / ( material.ior + 1.0 ) ) * specularColorFactor, vec3( 1.0 ) ) * specularIntensityFactor;';

/** Replace each first text in `source` by the second, and say so when three no longer has it. */
export function swap(source: string, ...changes: [from: string, to: string][]): string {
	for (const [from, to] of changes) {
		if (!source.includes(from)) console.warn(`three changed: no ${from} to patch`);
		source = source.replace(from, () => to);
	}
	return source;
}

/**
 * Replace `line` inside three's shader chunk `name`. onBeforeCompile sees
 * chunks as unexpanded `#include`s, so a plain replace on the shader never
 * reaches their lines: the chunk is inlined with the change; `after` follows
 * it.
 */
export function patchChunk(shader: string, name: keyof typeof THREE.ShaderChunk, line: string, by: string, after = ''): string {
	const chunk: string = THREE.ShaderChunk[name];
	if (!chunk.includes(line)) console.warn(`three changed ${name}: patch not applied`);
	return shader.replace(`#include <${name}>`, `${chunk.replace(line, by)}\n${after}`);
}

/** Set F0 to the GLSL expression `f0`; `after` runs once three's material setup is done. */
export function withF0(fragmentShader: string, f0: string, after = ''): string {
	return patchChunk(fragmentShader, 'lights_physical_fragment', F0_LINE, `material.specularColor = ${f0};`, after);
}

/**
 * The game's normal maths: `unitNormal` rebuilds Z, `addNormal` lays the
 * normal `detail` on `base`.
 */
export const NORMAL_GLSL = `
vec3 unitNormal( vec2 xy ) {
	return vec3( xy, sqrt( max( 1e-6, 1.0 - dot( xy, xy ) ) ) );
}
vec3 addNormal( vec3 base, vec3 detail ) {
	base.z += 1.0;
	detail.xy = -detail.xy;
	return normalize( base * dot( base, detail ) - detail * base.z );
}`;

/** A decal's coverage, as the game shapes it. max: `pow( 0, x )` is undefined in GLSL for small x. */
export const SHAPED_ALPHA_GLSL = `
float shapedAlpha( float alpha, float multiplier, float falloff ) {
	float a = alpha * multiplier;
	return a > 0.0 ? min( pow( a, max( falloff, 1e-5 ) ), 1.0 ) : 0.0;
}`;

export const MAP_N_LINE = 'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;';

/**
 * The environment only reflects, and only on metals. The game's inventory
 * has no reflection source of its own (its light group's environment probe
 * is off), so paint, leather and fabric get the rig lights' highlights
 * alone; the studio stands in for whatever lets the game's metals read as
 * metal. Metalness by F0: none below 0.08 (dielectrics are 0.02-0.06), full
 * from 0.25 (the game's layer packer treats specular above 0.25 as metal).
 *
 * In a location the environment is the game's own capture of the place, and
 * lights every surface (`uSurroundings` 1, see `lightBySurroundings`).
 */
export const IBL_LINE = '#include <lights_fragment_maps>';

export const SPECULAR_ONLY_IBL = `${IBL_LINE}
iblIrradiance *= uSurroundings;
float scMetal = max( uSurroundings, smoothstep( 0.08, 0.25, max( max( material.specularColor.r, material.specularColor.g ), material.specularColor.b ) ) );
radiance *= scMetal;
#ifdef USE_CLEARCOAT
clearcoatRadiance *= scMetal;
#endif`;

/** Glass keeps its reflections: they are what makes a visor read as glass. */
export const GLASS_IBL = `${IBL_LINE}
iblIrradiance *= uSurroundings;`;

const SURROUNDINGS = { value: 0 };

/**
 * Whether the environment lights every surface or only shines on metals.
 * Shared by every material, so a view sets it before each frame it draws.
 */
export function lightBySurroundings(on: boolean) {
	SURROUNDINGS.value = on ? 1 : 0;
}

/** Give `m`'s shader the `uSurroundings` its patches read. */
export function readSurroundings(m: THREE.Material): THREE.Material {
	const compile = m.onBeforeCompile;
	// Three's default key is the patch's source, which the wrapper would hide.
	if (!Object.hasOwn(m, 'customProgramCacheKey')) {
		const key = compile.toString();
		m.customProgramCacheKey = () => key;
	}
	m.onBeforeCompile = (shader, renderer) => {
		compile.call(m, shader, renderer);
		shader.uniforms.uSurroundings = SURROUNDINGS;
		shader.fragmentShader = swap(shader.fragmentShader, ['#include <common>', '#include <common>\nuniform float uSurroundings;']);
	};
	return m;
}
