// The flat pictures HardSurface and MeshDecal lay on a surface.
import * as THREE from 'three';
import type { Library } from '../library';
import type { SubMaterialInfo } from '../types';
import { type Palette, type Room, valuesOf, slot, srgb, ifRoom, grey } from './values';

/** A material's stencil: up to three flat colours laid on a surface. */
interface Stencil {
	map: THREE.Texture;
	defines: string[];
	uniforms: Record<string, THREE.IUniform>;
}

/**
 * STENCIL_MAP of HardSurface and MeshDecal: TexSlot7 (one colour each in R, G
 * and B), TexSlot8 breakup, TexSlot9 edge wear. The stencil's own sampler is
 * the caller's to reserve. `null` when there is no picture, or when it lies on
 * the second UV set, which the models do not carry.
 */
export async function loadStencil(lib: Library, s: SubMaterialInfo, palette: Palette | undefined, room: Room): Promise<Stencil | null> {
	const { has, num, rgb } = valuesOf(s);
	if (!has('STENCIL_MAP')) return null;
	if (num('UseUV2ForStencil', 0) > 0) return null;
	const named = slot(s, 'TexSlot7')?.file;
	const logo = named?.toLowerCase().startsWith('$tintpalettedecal') ?? false;
	const file = logo ? palette?.decal?.texture : named;
	const map = file && !file.startsWith('$') ? await lib.texture(file, 'color') : null;
	if (!map) return null;

	const colours = ['StencilDiffuseColor', 'StencilDiffuseColor2', 'StencilDiffuseColor3'].map((k) => rgb(k) ?? grey(1));
	const override = num('StencilTintOverride', 0);
	colours.forEach((c, i) => {
		const own = logo || override === 2 ? palette?.decal?.colors[i] : override === 1 ? palette?.entries[i]?.tint : undefined;
		if (own) c.copy(srgb(own));
	});
	const sticker = has('STENCIL_AS_STICKER');
	const breakup = await ifRoom(lib, room, slot(s, 'TexSlot8')?.file);
	const edge = sticker && num('WearBlendBase', 0) > 0 ? await ifRoom(lib, room, slot(s, 'TexSlot9')?.file) : null;
	return {
		map,
		defines: ['SC_STENCIL', sticker ? 'SC_STICKER' : '', breakup ? 'SC_BREAKUP' : '', edge ? 'SC_EDGE_WEAR' : ''].filter(Boolean),
		uniforms: {
			uStencilMap: { value: map },
			uStencilBreakup: { value: breakup },
			uStencilEdge: { value: edge },
			uStencilColour: { value: colours },
			uStencilF0: { value: ['StencilSpecularColor', 'StencilSpecularColor2', 'StencilSpecularColor3'].map((k) => rgb(k) ?? grey(0.04)) },
			// Tiling of the map, the breakup and the edge wear.
			uStencilTile: { value: new THREE.Vector3(num('StencilTiling', 1), num('StencilBreakupTiling', 10), num('StencilEdgeWearTiling', 10)) },
			// Opacity, glossiness, edge wear strength.
			uStencilLook: { value: new THREE.Vector3(num('StencilOpacity', 1), num('StencilGlossiness', 0.5), num('StencilEdgeWearStrength', 0.05)) },
			// How much the breakup changes colour and gloss.
			uStencilBreak: { value: new THREE.Vector2(num('StencilDiffuseBreakup', 0.5), num('StencilGlossBreakup', 0.5)) }
		}
	};
}

/** `readStencil`: the stencil at a point, colour, F0 and gloss multiplied by its alpha. */
export const STENCIL_GLSL = `
#ifdef SC_STENCIL
uniform sampler2D uStencilMap;
#ifdef SC_BREAKUP
uniform sampler2D uStencilBreakup;
#endif
#ifdef SC_EDGE_WEAR
uniform sampler2D uStencilEdge;
#endif
uniform vec3 uStencilColour[ 3 ], uStencilF0[ 3 ], uStencilTile, uStencilLook;
uniform vec2 uStencilBreak;
struct StencilValues {
	vec3 color;
	vec3 f0;
	float gloss;
	float alpha;
};
StencilValues readStencil( vec2 uv, float wear ) {
	vec3 d = texture2D( uStencilMap, uv * uStencilTile.x ).rgb;
	vec3 width = max( fwidth( d ), 1e-4 );
	vec3 breakup = vec3( 0.5, 0.5, 1.0 );
	#ifdef SC_BREAKUP
	breakup = texture2D( uStencilBreakup, uv * uStencilTile.y ).rgb;
	#endif
	#ifdef SC_EDGE_WEAR
	float worn = clamp( wear - texture2D( uStencilEdge, uv * uStencilTile.z ).r, 0.0, 1.0 ) * uStencilLook.z;
	d = min( d, max( max( d.r, d.g ), d.b ) - worn );
	#endif
	vec3 a = clamp( ( d - 0.5 ) / width + 0.5, 0.0, 1.0 );
	float kept = clamp( breakup.b * wear + 1.0 - wear, 0.0, 1.0 );
	a *= max( kept - wear * 0.5, 0.0 ) / ( 1.0 - wear * 0.5 );
	a.y *= 1.0 - a.x;
	a.z *= 1.0 - a.x - a.y;
	a *= uStencilLook.x;
	StencilValues v;
	v.alpha = a.x + a.y + a.z;
	v.color = ( uStencilColour[ 0 ] * a.x + uStencilColour[ 1 ] * a.y + uStencilColour[ 2 ] * a.z ) * ( 1.0 + ( breakup.r * 2.0 - 1.0 ) * uStencilBreak.x );
	v.f0 = uStencilF0[ 0 ] * a.x + uStencilF0[ 1 ] * a.y + uStencilF0[ 2 ] * a.z;
	v.gloss = uStencilLook.y * v.alpha * ( 1.0 + ( breakup.g * 2.0 - 1.0 ) * uStencilBreak.y );
	return v;
}
#endif`;
