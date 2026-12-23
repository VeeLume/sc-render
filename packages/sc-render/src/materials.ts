// SC submaterials as three.js materials. Each shader family is a
// MeshStandardMaterial whose texture sampling is patched in onBeforeCompile,
// so lighting and shadows stay three's own.
//
// Reconstructed behaviour, tuned against in-game screenshots (StarBreaker's
// Blender addon is the reference for slot roles):
//   Illum          TexSlot1 diffuse, TexSlot2 normal (+ gloss in `_ddna`),
//                  TexSlot4 specular map, Specular = F0, Shininess / 255
//                  scales gloss. Rules from the game's own shader source:
//                  - BLENDLAYER: a second surface (TexSlot9 diffuse, 3 ddna,
//                    10 specular, the BlendLayer2* parameters) over the
//                    first by (vertex alpha x TexSlot12 x (1 + BlendFactor))
//                    ^ BlendFalloff. On ships the first is the bare, worn
//                    surface and the second its paint. Such a material is
//                    never a decal. Without a mask only the first is drawn
//                    (what the game binds there is unknown).
//                  - DETAIL_MAPPING: TexSlot6, and 13 for the second
//                    surface, tiled by their own texture modifiers: R scales
//                    colour and B gloss by 1 + (2v - 1) x strength, G and A
//                    add a normal. ALPHAMASK_DETAILMAP fades it by alpha.
//                  - VERTCOLORS multiplies the colour (blue alone with a
//                    damage map) and, without a blend layer, the opacity.
//                  - DECAL: coverage (alpha x TexSlot12 with
//                    DECAL_OPACITY_MAP) shaped as MeshDecal's below.
//                  Glow, tint gradients, parallax and damage are not modelled.
//   GlassPBR       Diffuse is the glass tint (1 = clear, 0.05 = a dark visor;
//                  Opacity stays 1 and is not transparency), Specular = F0,
//                  Shininess / 255 = gloss, TexSlot2 normal. Drawn as a
//                  transparent layer whose opacity grows as the tint darkens;
//                  it casts no shadow. Thin film, dirt and glare not modelled.
//   HairPBR        Hair, brows, lashes, scalp caps (rules from the game's
//                  hair shader): TexSlot1 opacity, to the 2/3.
//                  Colour from melanin: m = BaseMelanin + noise^2 x
//                  BaseMelaninVariation, M = -ln(1 - m^2), absorption
//                  M(1-r)(0.5028, 0.8364, 1.644) + M r (0.3391, 0.9464, 3.4825)
//                  (r = BaseMelaninRedness), colour = exp(-5.8884 sqrt(abs.))
//                  x BaseTintColor. Dye: DyeColor (x the dye map, absent here)
//                  with pigment variation, coverage DyeAmount broken up by
//                  noise, fading in along the strand (vertex colour R) past
//                  DyeShift over DyeFadeout. Roughness 0.15 + 0.85 (1 -
//                  Smoothness). Opacity (red) grows by mip x 0.125 x
//                  OpacityMipScale, the mip counted from the file's largest.
//                  With CARD_ID_MAP the noise is TexSlot4, one value per
//                  strand, and the melanin varies around it: (id - 0.5) x
//                  BaseMelaninVariation x 0.5; else the engine's noise texture,
//                  a procedural stand-in here. PixelDepthOffset is not used:
//                  the game smooths its noise over time, here it only sinks
//                  lashes and brows into the skin.
//                  - HAIR_COAT (stubble, the skin under brows) has no strands
//                    and blends: opacity ^ (0.8 / OpacityMapGamma), dyed at
//                    the fixed length 0.015.
//                  - HAIR_CAP (the scalp's shade under the hair) blends too:
//                    TexSlot1 colour and alpha x BaseTintColor, no shine.
//                  Light: `HAIR_LIGHT_GLSL`, the game's own, with the mesh's
//                  baked occlusion (vertex colour G, B).
//   HumanSkin_V2   Rules from the game's shader source, by way of
//                  StarBreaker (preview_skin.rs): `SKIN_GLSL`. TexSlot1 is
//                  moved from SourceAverageColor to FinalSkinTone where
//                  TexSlot7 says so, then freckles and sun spots (TexSlot5
//                  mask, 10 id), the tattoo (9) and three makeup layers (13 to
//                  15). Specular x TexSlot4, gloss Shininess / 255 x TexSlot2
//                  x 0.8. A makeup's own shine is inferred. Light that
//                  scatters in the skin is a fit (SKIN_LIGHT_GLSL); wrinkles,
//                  sweat and the pore detail are not modelled.
//   Eye            The eyeball: IrisColor over TexSlot1, whose alpha is the
//                  iris. EYE_SPECULAR_OVERLAY is a wet film that only adds
//                  its highlight. EYE_AO_OVERLAY is the lids' shade: the game
//                  skips it for its screen-space occlusion, which this
//                  renderer has not, so here it is drawn. The cornea's
//                  refraction is not modelled.
//   Organic        Rocks and crystals: TexSlot10 albedo (else TexSlot3 diffuse),
//                  TexSlot2 ddna; TransmittanceColor glows through when
//                  TRANSMITTANCE_LIGHTING is on (a stand-in for the game's
//                  light transmission). Its detail layers are not modelled.
//   MeshDecal      Drawn over the surface it lies on, casting no shadow, unless
//                  DISABLE_ALPHA_BLEND. Colour sheet: TexSlot1 colour and
//                  coverage, TexSlot2 specular, TexSlot3 ddna. Coverage x
//                  vertex alpha (VERTCOLORS) is shaped as (coverage x
//                  DecalAlphaMultiplier) ^ DecalFalloff, alpha-tested, then
//                  scaled by Opacity. DecalDiffuseOpacity scales the colour
//                  alone: below 1 the decal is mostly relief and shine
//                  (`reliefBlending`). Alpha above AlphaGlowCutoff is glow.
//                  - Stencil (STENCIL_MAP): alone or over the sheet, see
//                    `readStencil`; `$TintPaletteDecal` is the palette's logo
//                    in the palette's logo colours.
//                  - Relief only (parallax, none of TexSlot5-8): TexSlot1 is a
//                    light grey relief sheet that multiplies the surface below.
//                  - Not drawn: `$RenderToTexture` (the game's live UI) and
//                    decals without a picture.
//                  Tint modes, wear of the sheet and parallax are not modelled.
//   HardSurface    Ship hulls and panels: a Primary MatLayer, packed like
//                  LayerBlend's below (palette included, but without the
//                  submaterial's Diffuse), with a Wear layer under it and a
//                  Secondary layer beside it. Rules from the game's own
//                  shader source:
//                  - Wear shows by WearBlendBase minus 0.95 x vertex alpha
//                    (VERTCOLORS), through the primary layer's TexSlot8 mask.
//                    Base 0, most materials, shows none: a new ship. Without
//                    WEAR_LAYER the primary wears itself (`ownWearColours`).
//                  - Secondary: a height (its TexSlot8, raised by wear and
//                    SecondaryLayerHeightBias) against the primary's flat 1;
//                    the higher one shows. It takes no palette colours.
//                  - Stencil: flat colours on the primary layer only, under
//                    the wear; as a sticker also its own F0 and gloss.
//                  - IRIDESCENCE: TexSlot10, read by the angle between view
//                    and surface, tints the F0.
//                  - A layer's TexSlot6 specular map multiplies its F0 with
//                    USE_SPECULAR_MAPS, else its average does.
//                  - Its TexSlot7 detail map (USE_DETAIL_MAPS) scales colour
//                    and gloss by 1 + (2v - 1) x strength and adds its normal.
//                  - Material: vertex blue (VERTCOLORS) and TexSlot1 macro AO
//                    on colour and F0, TexSlot3 macro normal whose gloss
//                    multiplies the layers', both by MacroTiling.
//                  - Not drawn: stencils and macro maps on the second UV set
//                    (UseUV2ForStencil, USE_UV2_FOR_MACRO_MAPS), which the
//                    models do not carry. With more maps than samplers,
//                    specular, detail and breakup maps go first.
//                  Paint primer, retroreflection, emission and parallax are
//                  not modelled.
//   LayerBlend_V2  Up to four MatLayers BaseLayer1-4 (each a `Layer` .mtl with
//                  TexSlot1 diffuse, TexSlot2 ddna). The rules below follow
//                  the game's own G-buffer shader (read from the local Vulkan
//                  shader cache; only the rules are kept here):
//                  - TexSlot12 blend map (sampled as sRGB, as the texture's
//                    engine flag asks), in priority order: layer 1 by R,
//                    layer 2 by G of the rest, layer 3 by B of what is left,
//                    the last layer fills the remainder.
//                  - Per layer (the game's layer packer): colour = layer
//                    Diffuse x submaterial Diffuse x texture; F0 = layer
//                    Specular; gloss = Shininess / 255 x GlossMult x texture
//                    gloss (the submaterial's Specular and Shininess play no
//                    part); tiling = UVTiling x the layer's LayerTiling.
//                  - The layer's TintMode says what is tinted: 1 the colour,
//                    2 the F0, 0 both. TintColor multiplies the colour; on
//                    F0 it applies as is to cloth, as hue only to metals and
//                    not at all otherwise. PaletteTint 1-3 takes the tint
//                    palette's entry A-C, multiplying the colour and
//                    replacing the F0 by the same split; the entry's
//                    glossiness always multiplies the layer gloss.
//                  - TexSlot13 HueAoLum map: .z scales colour and F0 by
//                    0.8-1.2, .x hue-shifts them through the engine's hue LUT,
//                    .y is ambient occlusion on both.
//                  - Layer ShadingModel 4 (fabrics) is drawn as sheen instead
//                    of specular, 1 and 3 (`_clearcoat` layers) with a clear
//                    coat: stand-ins for the game's deferred lighting models.
//                  TexSlot3 macro normal, whose gloss multiplies the blended
//                  layers' gloss; layer textures tiled by the layer's
//                  UVTiling. With the DECALS feature, TexSlot9 is a decal
//                  sheet placed by the vertex colour (24 bits -> two 12-bit
//                  coordinates, StarBreaker addon's layer_blend_decals);
//                  DiffuseDecalGloss / DiffuseDecalSpec are the decal's own
//                  surface. Wear layers are not drawn (a new item has no
//                  wear, and the game then draws the base layers only);
//                  HEIGHT_MAP, vertex AO and the detail maps are not modelled.
import * as THREE from 'three';
import type { LayerInfo, PartLook, SubMaterialInfo } from './types';
import type { Library } from './library';
import type { Palette } from './cell';

const NO_DRAW = new Set(['NoDraw']);

/** A submaterial's named values, a saved character's in place of its own. */
function valuesOf(s: SubMaterialInfo, look?: PartLook) {
	const own = (k: string) => s.params.find(([key]) => key === k)?.[1];
	return {
		num(k: string, fallback: number): number {
			const v = look?.params.find(([key]) => key === k)?.[1] ?? Number(own(k) ?? fallback);
			return Number.isFinite(v) ? v : fallback;
		},
		/** `null` when neither names the colour. */
		rgb(k: string): THREE.Color | null {
			const saved = look?.colors.find(([key]) => key === k)?.[1];
			if (saved) return srgb(saved);
			const v = (own(k) ?? '').split(',').map(Number);
			return v.length >= 3 && v.every(Number.isFinite) ? color([v[0], v[1], v[2]]) : null;
		},
		file(name: string): string | undefined {
			const file = look?.textures.find(([key]) => key === name)?.[1] ?? slot(s, name)?.file;
			return file?.startsWith('$') ? undefined : file;
		}
	};
}

function slot(s: SubMaterialInfo, name: string) {
	return s.textures.find((t) => t.slot === name);
}

const isNormal = (file: string) => /_ddna?\./i.test(file) || /_ddna?$/i.test(file);
const hasGloss = (file: string) => /_ddna\./i.test(file);

/**
 * CryEngine's specular/gloss workflow: diffuse at full strength, `Specular`
 * is F0. Patch three's physical shader so F0 is that colour (times the
 * optional specular map) instead of the IOR-derived 0.04; metalness stays 0.
 */
const F0_LINE =
	'material.specularColor = min( pow2( ( material.ior - 1.0 ) / ( material.ior + 1.0 ) ) * specularColorFactor, vec3( 1.0 ) ) * specularIntensityFactor;';

/**
 * Replace `line` inside three's shader chunk `name`. onBeforeCompile sees
 * chunks as unexpanded `#include`s, so a plain replace on the shader never
 * reaches their lines: the chunk is inlined with the change; `after` follows
 * it.
 */
function patchChunk(shader: string, name: keyof typeof THREE.ShaderChunk, line: string, by: string, after = ''): string {
	const chunk: string = THREE.ShaderChunk[name];
	if (!chunk.includes(line)) console.warn(`three changed ${name}: patch not applied`);
	return shader.replace(`#include <${name}>`, `${chunk.replace(line, by)}\n${after}`);
}

/** Set F0 to the GLSL expression `f0`; `after` runs once three's material setup is done. */
function withF0(fragmentShader: string, f0: string, after = ''): string {
	return patchChunk(fragmentShader, 'lights_physical_fragment', F0_LINE, `material.specularColor = ${f0};`, after);
}

/**
 * The game's normal maths: `unitNormal` rebuilds Z, `addNormal` lays the
 * normal `detail` on `base`.
 */
const NORMAL_GLSL = `
vec3 unitNormal( vec2 xy ) {
	return vec3( xy, sqrt( max( 1e-6, 1.0 - dot( xy, xy ) ) ) );
}
vec3 addNormal( vec3 base, vec3 detail ) {
	base.z += 1.0;
	detail.xy = -detail.xy;
	return normalize( base * dot( base, detail ) - detail * base.z );
}`;

/** A decal's coverage, as the game shapes it. max: `pow( 0, x )` is undefined in GLSL for small x. */
const SHAPED_ALPHA_GLSL = `
float shapedAlpha( float alpha, float multiplier, float falloff ) {
	float a = alpha * multiplier;
	return a > 0.0 ? min( pow( a, max( falloff, 1e-5 ) ), 1.0 ) : 0.0;
}`;

const MAP_N_LINE = 'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;';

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
const IBL_LINE = '#include <lights_fragment_maps>';
const SPECULAR_ONLY_IBL = `${IBL_LINE}
iblIrradiance *= uSurroundings;
float scMetal = max( uSurroundings, smoothstep( 0.08, 0.25, max( max( material.specularColor.r, material.specularColor.g ), material.specularColor.b ) ) );
radiance *= scMetal;
#ifdef USE_CLEARCOAT
clearcoatRadiance *= scMetal;
#endif`;
/** Glass keeps its reflections: they are what makes a visor read as glass. */
const GLASS_IBL = `${IBL_LINE}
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
function readSurroundings(m: THREE.Material): THREE.Material {
	const compile = m.onBeforeCompile;
	// Three's default key is the patch's source, which the wrapper would hide.
	if (!Object.hasOwn(m, 'customProgramCacheKey')) {
		const key = compile.toString();
		m.customProgramCacheKey = () => key;
	}
	m.onBeforeCompile = (shader, renderer) => {
		compile.call(m, shader, renderer);
		shader.uniforms.uSurroundings = SURROUNDINGS;
		shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uSurroundings;');
	};
	return m;
}

function color(c: [number, number, number]): THREE.Color {
	return new THREE.Color().setRGB(c[0], c[1], c[2]);
}

function srgb(c: [number, number, number]): THREE.Color {
	return new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
}

/**
 * Whether a submaterial's surface is drawn: proxies are not, nor the sheets the
 * game paints its live interface on (a mobiGlas's projected screen), which
 * would be blank white.
 */
function isDrawn(s: SubMaterialInfo): boolean {
	const liveScreen = s.shader === 'UIPlane' && s.textures.some((t) => t.file === '$RenderToTexture');
	return !NO_DRAW.has(s.shader) && !s.name.startsWith('$') && !liveScreen;
}

/** One submaterial; `null` for parts that are not drawn (proxies). */
export async function buildMaterial(lib: Library, s: SubMaterialInfo, palette?: Palette, look?: PartLook): Promise<THREE.Material | null> {
	if (!isDrawn(s)) return null;
	const m = await familyMaterial(lib, s, palette, look);
	if (!m) return null;
	const soft = softEdges.get(m);
	if (soft) readSurroundings(soft);
	return readSurroundings(m);
}

/**
 * What a surface is drawn with a second time, after everything solid: the
 * edges of hair strands are finer than a pixel, so their solid middle is drawn
 * first and the rest blends over it.
 */
export const softEdges = new WeakMap<THREE.Material, THREE.Material>();

async function familyMaterial(lib: Library, s: SubMaterialInfo, palette?: Palette, look?: PartLook): Promise<THREE.Material | null> {
	if (s.shader.startsWith('LayerBlend')) return layerBlend(lib, s, palette);
	if (s.shader === 'GlassPBR') return glass(lib, s);
	if (s.shader === 'Organic') return organic(lib, s);
	if (s.shader === 'HairPBR') return s.features.includes('HAIR_CAP') ? hairCap(lib, s, look) : hair(lib, s, look);
	if (s.shader === 'HumanSkin_V2') return skin(lib, s, look);
	if (s.shader === 'Eye') return eye(lib, s, look);
	if (s.shader === 'MeshDecal') return meshDecal(lib, s, palette);
	if (s.shader === 'HardSurface' && s.layers.length) return hardSurface(lib, s, palette);
	return illum(lib, s);
}

/** A material's stencil: up to three flat colours laid on a surface. */
interface Stencil {
	map: THREE.Texture;
	defines: string[];
	uniforms: Record<string, THREE.IUniform>;
}

/** Texture samplers a material may still use, counted down as they are taken. */
interface Room {
	left: number;
}

/** Load an optional texture if a sampler is left for it. */
async function ifRoom(lib: Library, room: Room, file: string | undefined): Promise<THREE.Texture | null> {
	if (!file || file.startsWith('$') || room.left < 1) return null;
	const tex = await lib.texture(file, 'color');
	if (tex) room.left--;
	return tex;
}

/**
 * STENCIL_MAP of HardSurface and MeshDecal: TexSlot7 (one colour each in R, G
 * and B), TexSlot8 breakup, TexSlot9 edge wear. The stencil's own sampler is
 * the caller's to reserve. `null` when there is no picture, or when it lies on
 * the second UV set, which the models do not carry.
 */
async function loadStencil(lib: Library, s: SubMaterialInfo, palette: Palette | undefined, room: Room): Promise<Stencil | null> {
	if (!s.features.includes('STENCIL_MAP')) return null;
	const param = (k: string) => s.params.find(([key]) => key.toLowerCase() === k.toLowerCase())?.[1];
	const num = (k: string, fallback: number) => {
		const v = Number(param(k) ?? fallback);
		return Number.isFinite(v) ? v : fallback;
	};
	const rgb = (k: string, fallback: number) => {
		const v = (param(k) ?? '').split(',').map(Number);
		return v.length >= 3 && v.every(Number.isFinite) ? color([v[0], v[1], v[2]]) : new THREE.Color(fallback, fallback, fallback);
	};
	if (num('UseUV2ForStencil', 0) > 0) return null;
	const named = slot(s, 'TexSlot7')?.file;
	const logo = named?.toLowerCase().startsWith('$tintpalettedecal') ?? false;
	const file = logo ? palette?.decal?.texture : named;
	const map = file && !file.startsWith('$') ? await lib.texture(file, 'color') : null;
	if (!map) return null;

	const colours = ['StencilDiffuseColor', 'StencilDiffuseColor2', 'StencilDiffuseColor3'].map((k) => rgb(k, 1));
	const override = num('StencilTintOverride', 0);
	colours.forEach((c, i) => {
		const own = logo || override === 2 ? palette?.decal?.colors[i] : override === 1 ? palette?.entries[i]?.tint : undefined;
		if (own) c.copy(srgb(own));
	});
	const sticker = s.features.includes('STENCIL_AS_STICKER');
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
			uStencilF0: { value: ['StencilSpecularColor', 'StencilSpecularColor2', 'StencilSpecularColor3'].map((k) => rgb(k, 0.04)) },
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
const STENCIL_GLSL = `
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

/** Blend `m` over the surface it lies on. */
function overlay(m: THREE.Material) {
	m.transparent = true;
	m.depthWrite = false;
	liftOff(m);
}

/** A decal's mesh lies exactly on its host's: pull it towards the camera. */
function liftOff(m: THREE.Material) {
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
function reliefBlending(m: THREE.Material) {
	m.blending = THREE.CustomBlending;
	m.blendSrc = THREE.OneFactor;
	m.blendDst = THREE.SrcAlphaFactor;
	m.blendSrcAlpha = THREE.ZeroFactor;
	m.blendDstAlpha = THREE.OneFactor;
}

/** The shader for `reliefBlending`: `diffuseColor.a` is the decal's coverage, `colour` how much its colour shows. */
function withRelief(fragmentShader: string, colour: string): string {
	return fragmentShader
		.replace(
			'#include <lights_physical_pars_fragment>',
			`#include <lights_physical_pars_fragment>
vec3 flatNormal, flatIrradiance, bumpIrradiance;
ReflectedLight flatLight;
void directTwice( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	flatIrradiance += saturate( dot( flatNormal, directLight.direction ) ) * directLight.color;
	bumpIrradiance += saturate( dot( geometryNormal, directLight.direction ) ) * directLight.color;
	RE_Direct_Physical( directLight, geometryPosition, flatNormal, geometryViewDir, geometryClearcoatNormal, material, flatLight );
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
}
#undef RE_Direct
#define RE_Direct directTwice`
		)
		.replace(
			'#include <lights_fragment_begin>',
			`flatNormal = nonPerturbedNormal;
flatIrradiance = bumpIrradiance = vec3( 0.0 );
flatLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
#include <lights_fragment_begin>`
		)
		.replace(
			'#include <dithering_fragment>',
			`vec3 around = ambientLightColor + iblIrradiance + 1e-4;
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
gl_FragColor = vec4( mix( shine * diffuseColor.a, gl_FragColor.rgb, colourAlpha ), ( 1.0 - colourAlpha ) * mix( 1.0, pow( shade, 1.0 / 2.2 ), diffuseColor.a ) );`
		);
}

/** `null` when the picture is one we do not have (see the file's header). */
async function meshDecal(lib: Library, s: SubMaterialInfo, palette?: Palette): Promise<THREE.Material | null> {
	const has = (feature: string) => s.features.includes(feature);
	/** A slot's file; `$RenderToTexture` and `$TintPaletteDecal` are not files. */
	const file = (name: string) => {
		const f = slot(s, name)?.file;
		return f && !f.startsWith('$') ? f : undefined;
	};
	const param = (k: string) => s.params.find(([key]) => key === k)?.[1];
	const num = (k: string, fallback: number) => {
		const v = Number(param(k) ?? fallback);
		return Number.isFinite(v) ? v : fallback;
	};

	const sheetFile = file('TexSlot1');
	const sheet = sheetFile ? await lib.texture(sheetFile, 'color') : null;
	const stencil = await loadStencil(lib, s, palette, { left: 2 });
	const map = sheet ?? stencil?.map;
	if (!map) return null;

	const vertexColour = has('VERTCOLORS');
	const relief =
		!!sheet &&
		has('PARALLAX_OCCLUSION_MAPPING') &&
		!has('STENCIL_MAP') &&
		!['TexSlot5', 'TexSlot6', 'TexSlot7', 'TexSlot8'].some((n) => slot(s, n));
	const blended = !has('DISABLE_ALPHA_BLEND');
	const defines = [sheet ? 'SC_SHEET' : '', ...(stencil?.defines ?? []), vertexColour ? 'SC_VERTEX_COLOUR' : '', blended ? 'SC_BLEND' : '', relief ? 'SC_RELIEF' : ''].filter(Boolean);

	const uniforms = {
		uOpacity: { value: s.opacity },
		uAlphaRef: { value: s.alpha_test },
		uFalloff: { value: num('DecalFalloff', 1) },
		uAlphaMul: { value: num('DecalAlphaMultiplier', 1) },
		uGlowCutoff: { value: num('AlphaGlowCutoff', 0) },
		uColourOpacity: { value: num('DecalDiffuseOpacity', 1) },
		uDecalWear: { value: sheet ? num('WearBlendBase', 0) : 0 },
		...stencil?.uniforms
	};
	/** Sets the decal's colour and opacity; the same for both materials below. */
	const patch = (shader: THREE.WebGLProgramParametersWithUniforms) => {
		Object.assign(shader.uniforms, uniforms);
		shader.vertexShader = shader.vertexShader
			.replace('#include <common>', '#include <common>\nattribute vec4 scColor;\nvarying vec4 vScColor;')
			.replace('#include <uv_vertex>', '#include <uv_vertex>\nvScColor = scColor;');
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				`#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}uniform float uOpacity, uAlphaRef, uFalloff, uAlphaMul, uGlowCutoff, uColourOpacity, uDecalWear;
varying vec4 vScColor;${SHAPED_ALPHA_GLSL}${STENCIL_GLSL}`
			)
			.replace(
				'#include <map_fragment>',
				`float decalAlpha = 0.0;
#ifdef SC_SHEET
vec4 sheet = texture2D( map, vMapUv );
decalAlpha = sheet.a;
diffuseColor.rgb *= sheet.rgb;
#ifdef SC_VERTEX_COLOUR
decalAlpha *= vScColor.a;
diffuseColor.rgb *= vScColor.rgb;
#endif
// Above the cutoff the sheet's alpha is glow, not coverage.
if ( uGlowCutoff > 0.0 ) decalAlpha = min( decalAlpha / uGlowCutoff, 1.0 );
decalAlpha = shapedAlpha( decalAlpha, uAlphaMul, uFalloff );
#endif
#ifdef SC_STENCIL
StencilValues stencil = readStencil( vMapUv, uDecalWear );
#ifdef SC_SHEET
diffuseColor.rgb = diffuseColor.rgb * ( 1.0 - stencil.alpha ) + stencil.color;
decalAlpha = decalAlpha * ( 1.0 - stencil.alpha ) + stencil.alpha;
#else
diffuseColor.rgb = stencil.color;
decalAlpha = stencil.alpha;
#endif
#endif
if ( decalAlpha < uAlphaRef ) discard;
#ifdef SC_BLEND
diffuseColor.a = decalAlpha * uOpacity;
#if defined( SC_SHEET ) && ! defined( SC_ENGRAVED )
diffuseColor.a *= uColourOpacity;
#endif
#else
diffuseColor.a = 1.0;
#endif
#ifdef SC_RELIEF
// Blended as host x this: 1 leaves the host alone.
diffuseColor = vec4( mix( vec3( 1.0 ), diffuseColor.rgb, diffuseColor.a ), 1.0 );
#endif`
			);
	};
	// A mesh without vertex colours reads white.
	const whiteVertices = { defaultAttributeValues: { scColor: [1, 1, 1, 1] }, userData: { noShadow: true } };
	const key = `meshDecal-${defines.join('-')}`;

	if (relief) {
		const m = new THREE.MeshBasicMaterial({ color: color(s.diffuse), map, toneMapped: false });
		Object.assign(m, whiteVertices);
		m.blending = THREE.CustomBlending;
		m.blendSrc = THREE.ZeroFactor;
		m.blendDst = THREE.SrcColorFactor;
		m.blendSrcAlpha = THREE.ZeroFactor;
		m.blendDstAlpha = THREE.OneFactor;
		overlay(m);
		m.customProgramCacheKey = () => key;
		m.onBeforeCompile = patch;
		return m;
	}

	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), map, metalness: 0, roughness: 1 });
	Object.assign(m, whiteVertices);
	const nrm = file('TexSlot3');
	if (nrm && isNormal(nrm)) {
		m.normalMap = await lib.texture(nrm, 'normal');
		if (hasGloss(nrm)) m.roughnessMap = await lib.texture(nrm, 'gloss');
	}
	const engraved = blended && !!sheet && !!m.normalMap && uniforms.uColourOpacity.value < 1;
	if (engraved) defines.push('SC_ENGRAVED');
	const specFile = file('TexSlot2');
	const specMap = specFile ? await lib.texture(specFile, 'color') : null;
	const gloss = m.roughnessMap ? 'texture2D( roughnessMap, vRoughnessMapUv ).g * uGlossMul' : 'uGlossMul';
	if (blended) overlay(m);
	else liftOff(m);
	if (engraved) reliefBlending(m);
	m.customProgramCacheKey = () => `${key}${engraved ? '-engraved' : ''}${specMap ? '-spec' : ''}`;
	m.onBeforeCompile = (shader) => {
		patch(shader);
		Object.assign(shader.uniforms, {
			uGlossMul: { value: s.shininess / 255 },
			uF0: { value: color(s.specular) },
			uSpecMap: { value: specMap }
		});
		shader.fragmentShader = withF0(
			shader.fragmentShader
				.replace('#include <common>', `#include <common>\nuniform float uGlossMul;\nuniform vec3 uF0;${specMap ? '\nuniform sampler2D uSpecMap;' : ''}`)
				.replace(
					'#include <roughnessmap_fragment>',
					`vec3 decalF0 = ${specMap ? 'uF0 * texture2D( uSpecMap, vMapUv ).rgb' : 'uF0'};
float roughnessFactor = 1.0 - ${gloss};
#ifdef SC_STICKER
#ifdef SC_SHEET
decalF0 = decalF0 * ( 1.0 - stencil.alpha ) + stencil.f0;
roughnessFactor = 1.0 - ( ( 1.0 - roughnessFactor ) * ( 1.0 - stencil.alpha ) + stencil.gloss );
#else
decalF0 = stencil.f0;
roughnessFactor = 1.0 - stencil.gloss;
#endif
#endif`
				)
				.replace(IBL_LINE, SPECULAR_ONLY_IBL),
			'decalF0'
		);
		if (engraved) shader.fragmentShader = withRelief(shader.fragmentShader, 'uColourOpacity');
	};
	return m;
}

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

async function illum(lib: Library, s: SubMaterialInfo): Promise<THREE.Material> {
	const has = (feature: string) => s.features.includes(feature);
	const param = (k: string) => s.params.find(([key]) => key === k)?.[1];
	const num = (k: string, fallback: number) => {
		const v = Number(param(k) ?? fallback);
		return Number.isFinite(v) ? v : fallback;
	};
	const rgb = (k: string) => {
		const v = (param(k) ?? '').split(',').map(Number);
		return v.length >= 3 && v.every(Number.isFinite) ? color([v[0], v[1], v[2]]) : new THREE.Color(1, 1, 1);
	};
	const picture = async (name: string) => {
		const file = slot(s, name)?.file;
		return file && !file.startsWith('$') && !isNormal(file) ? lib.texture(file, 'color') : null;
	};
	const normalGloss = async (name: string) => {
		const file = slot(s, name)?.file;
		return file && isNormal(file) ? lib.texture(file, 'normal_gloss') : null;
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
			color: rgb('BlendLayer2DiffuseColor'),
			f0: rgb('BlendLayer2SpecularColor'),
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
		shader.vertexShader = shader.vertexShader
			.replace('#include <common>', '#include <common>\nattribute vec4 scColor;\nvarying vec4 vScColor;')
			.replace('#include <uv_vertex>', '#include <uv_vertex>\nvScColor = scColor;');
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
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				`#include <common>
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
}`
			)
			.replace(
				'#include <map_fragment>',
				`${readLayer(0, 'first', 'map', 'normalMap')}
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
diffuseColor *= surf.color;`
			)
			// Done above, before the opacity that only fades.
			.replace('#include <alphatest_fragment>', '')
			.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - surf.gloss;')
			.replace(IBL_LINE, SPECULAR_ONLY_IBL);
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

async function glass(lib: Library, s: SubMaterialInfo): Promise<THREE.Material> {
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
			shader.fragmentShader
				.replace('#include <common>', '#include <common>\nuniform vec3 uF0;')
				.replace(IBL_LINE, GLASS_IBL),
			'uF0'
		);
	};
	m.userData.noShadow = true;
	return m;
}

/** The scalp's shade under the hair: a soft layer without shine. */
async function hairCap(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material | null> {
	const v = valuesOf(s, look);
	const file = v.file('TexSlot1');
	const map = file ? await lib.texture(file, 'color') : null;
	if (!map) return null;
	const m = new THREE.MeshLambertMaterial({ map, color: color(s.diffuse).multiply(v.rgb('BaseTintColor') ?? new THREE.Color(1, 1, 1)) });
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
 * A stand-in: hair casts no shadow here, so how much of it lies before the
 * light is told from the model's normals, which follow the hairdo as a whole.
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

/**
 * `look`: a saved character's dye for this item.
 */
async function hair(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material> {
	const v = valuesOf(s, look);
	const { num } = v;
	const white = new THREE.Color(1, 1, 1);
	const coat = s.features.includes('HAIR_COAT');
	const idFile = s.features.includes('CARD_ID_MAP') ? v.file('TexSlot4') : undefined;
	const idMap = idFile ? await lib.texture(idFile, 'color') : null;
	// A cap without melanin params (a scalp under the hair) keeps its Diffuse.
	const hasMelanin = s.params.some(([k]) => k === 'BaseMelanin');
	const opacity = slot(s, 'TexSlot1');
	const alphaMap = opacity ? await lib.texture(opacity.file, 'color') : null;
	const uniforms = {
		uMelanin: { value: num('BaseMelanin', 0.5) },
		uRedness: { value: num('BaseMelaninRedness', 0) },
		uMelaninVar: { value: num('BaseMelaninVariation', 0) },
		uTint: { value: v.rgb('BaseTintColor') ?? white },
		uDyeColor: { value: v.rgb('DyeColor') ?? white },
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
		shader.vertexShader = patchChunk(shader.vertexShader, 'shadowmap_vertex', bias, `( ${bias} + ${HAIR_SHADOW_LIFT} )`)
			.replace('#include <common>', '#include <common>\nattribute vec4 scColor;\n// How far along the strand, and twice how open it lies.\nvarying vec3 vStrand;\nvarying vec2 vHairUv;\nattribute vec3 scAlong;\nvarying vec3 vAlong;')
			.replace('#include <uv_vertex>', '#include <uv_vertex>\nvStrand = scColor.rgb;\nvHairUv = uv;')
			.replace(
				'#include <skinnormal_vertex>',
				`#include <skinnormal_vertex>
vAlong = scAlong;
#ifdef USE_SKINNING
vAlong = ( skinMatrix * vec4( vAlong, 0.0 ) ).xyz;
#endif
vAlong = ( modelViewMatrix * vec4( vAlong, 0.0 ) ).xyz;`
			);
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				`#include <common>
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
float hairOcclusion = 1.0, hairReflectance = 1.0, hairGlint = 0.05, hairRough = 0.5;`
			)
			.replace(
				'#include <color_fragment>',
				`#include <color_fragment>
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
diffuseColor.rgb = hairCol;`
			)
			.replace(
				'#include <alphamap_fragment>',
				// Opacity is the map's red channel (BC5), thickened in smaller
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
#endif`
			)
			.replace(
				'#include <roughnessmap_fragment>',
				`hairRough = 0.15 + ( 1.0 - uSmooth ) * 0.85;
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
float roughnessFactor = hairRough;`
			)
			.replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>${HAIR_LIGHT_GLSL}`)
			.replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>\n${HAIR_ALONG_GLSL}`)
			.replace(IBL_LINE, SPECULAR_ONLY_IBL);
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
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <alphamap_fragment>', 'diffuseColor.a = pow( texture2D( alphaMap, vAlphaMapUv ).r, 2.0 / 3.0 );')
			.replace('#include <alphatest_fragment>', 'if ( diffuseColor.a < fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) ) discard;');
	};
	return m;
}

/** How far off the hair its shadows are looked up, in cell units: `hairShading` has its own shade within the hair. */
const HAIR_SHADOW_LIFT = '0.008';

/** Where a tattoo or makeup picture lies on the skin: a grid of 8 x 8 tiles. */
const tilesOf = (v: ReturnType<typeof valuesOf>, prefix: string) =>
	new THREE.Vector4(v.num(`${prefix}NumTilesU`, 8), v.num(`${prefix}NumTilesV`, 8), v.num(`${prefix}OffsetU`, 0), v.num(`${prefix}OffsetV`, 0));

/**
 * Light that enters skin comes out a little further on, red the furthest: it
 * reaches past the edge of the lit side. A fit to the look in the game, which
 * blurs the light on the screen instead. The fine normal map shapes the shine
 * more than the scattered light.
 */
const SKIN_LIGHT_GLSL = `
void RE_Direct_Skin( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	vec3 L = directLight.direction;
	float dotNL = clamp( dot( geometryNormal, L ), 0.0, 1.0 );
	reflectedLight.directSpecular += dotNL * directLight.color * BRDF_GGX( L, geometryViewDir, geometryNormal, material );
	const vec3 reach = vec3( 0.36, 0.22, 0.17 );
	float smoothNL = dot( normalize( vNormal ), L );
	vec3 bent = mix( vec3( dot( geometryNormal, L ) ), vec3( smoothNL ), vec3( 0.7, 0.45, 0.3 ) );
	vec3 lit = clamp( ( bent + reach ) / ( 1.0 + reach ), 0.0, 1.0 );
	// Skin facing the light keeps its own colour.
	reflectedLight.directDiffuse += pow( lit, 1.0 + reach ) * directLight.color * BRDF_Lambert( material.diffuseColor );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Skin`;

/** How far off the skin its shadows are looked up, in cell units (a figure is about 1 tall). */
const SKIN_SHADOW_LIFT = '0.001';

/** The skin's colour, step by step as the game's shader builds it. */
const SKIN_GLSL = `
float skinLum( vec3 c ) {
	return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
}
vec3 skinTone( vec3 albedo, vec2 mask ) {
	vec3 d = abs( albedo - uToneSource );
	float shift = skinLum( uTone ) - skinLum( uToneSource );
	float detail = mix( uToneDetail, min( uToneDetail, 1.0 ), clamp( max( max( d.r, d.g ), d.b ) * 4.0, 0.0, 1.0 ) );
	detail *= shift < 0.0 ? 1.0 + clamp( -2.0 * shift, 0.0, 1.0 ) : 1.0 / ( 1.0 + clamp( shift, 0.0, 1.0 ) );
	detail *= mask.y;
	vec3 details = albedo / max( uToneSource, 1e-6 );
	details.gb = mix( details.gb, vec2( dot( details.gb, vec2( 0.7, 0.3 ) ) ), clamp( 4.0 * abs( uToneSource.g - uTone.g ), 0.0, 1.0 ) );
	vec3 toned = clamp( pow( max( details, 1e-6 ), vec3( detail ) ) * uTone, 0.0, 1.0 );
	return mix( albedo, toned, mask.x );
}
vec2 skinTile( vec2 uv, vec4 tiles, float mirror ) {
	vec2 t = uv - 0.0625 * ( 8.0 - tiles.xy + mod( tiles.xy, 2.0 ) * vec2( 1.0, -1.0 ) );
	t += 0.125 * tiles.zw * vec2( -1.0, 1.0 );
	t /= 0.125 * tiles.xy;
	if ( mirror > 0.5 ) {
		float u = mirror == 2.0 ? t.x : 1.0 - t.x;
		t.x = mirror == 1.0 ? abs( u * 2.0 - 1.0 ) : u * 2.0 - 1.0;
	}
	return t;
}
bool inTile( vec2 t ) {
	return t.x >= 0.0 && t.x < 1.0 && t.y >= 0.0 && t.y < 1.0;
}
#ifdef SC_BLEMISH
vec3 blemish( vec3 albedo, vec2 look, float mask, float id, float dark ) {
	float melanin = min( dark + ( 1.0 - id ) * 0.2, 1.0 );
	vec3 spot = mix( vec3( 0.53948, 0.158961, 0.068478 ), vec3( 0.004391, 0.003035, 0.001821 ), melanin );
	return mix( albedo, spot, look.x >= id ? mask * look.y : 0.0 );
}
#endif
#ifdef SC_TATTOO
vec3 tattooInk( vec2 uv ) {
	vec2 t = skinTile( uv, uTattooTiles, uTattoo.z );
	// Read before the branch: derivatives need every pixel.
	vec4 tex = texture2D( uTattooMap, t );
	if ( ! inTile( t ) ) return vec3( 1.0 );
	float angle = uTattoo.x * 6.2831853;
	float s = sin( angle ) * 0.57735, c = cos( angle ), third = ( 1.0 - c ) / 3.0;
	vec3 r = sqrt( tex.rgb );
	vec3 turned = clamp( vec3(
		dot( vec3( c + third, third - s, third + s ), r ),
		dot( vec3( third + s, c + third, third - s ), r ),
		dot( vec3( third - s, third + s, c + third ), r ) ), 0.0, 1.0 );
	vec3 ink = mix( tex.rgb, turned * turned, tex.a );
	ink.rg = clamp( ink.rg + 0.1 * uTattoo.y, 0.0, 1.0 );
	return mix( vec3( 1.0 ), ink, clamp( 1.0 - uTattoo.y * 0.3, 0.0, 1.0 ) );
}
#endif
#ifdef SC_MAKEUP
struct SkinValues {
	vec3 color;
	vec3 f0;
	float gloss;
};
void makeup( inout SkinValues v, vec4 texel, vec2 t, float cavity, vec4 opacity, vec3 colors[ 3 ], vec3 smoothness, vec3 metal ) {
	if ( ! inTile( t ) ) return;
	vec3 a = texel.rgb * opacity.rgb;
	a.g *= 1.0 - a.r;
	a.b *= 1.0 - a.r - a.g;
	a *= mix( 1.0, cavity, opacity.w );
	float sum = a.r + a.g + a.b;
	v.color *= 1.0 - sum;
	v.f0 *= 1.0 - sum;
	v.gloss = v.gloss * ( 1.0 - sum ) + dot( smoothness, a );
	for ( int i = 0; i < 3; i ++ ) {
		vec3 c = colors[ i ];
		c *= clamp( 0.45 / max( dot( c, vec3( 0.1, 0.7, 0.2 ) ), 0.01 ), 0.0, 1.0 );
		v.color += c * ( 1.0 - metal[ i ] ) * a[ i ];
		v.f0 += mix( vec3( 0.04 ), c, metal[ i ] ) * a[ i ];
	}
}
#endif`;

/**
 * Skin. `look`: a saved character's tone, blemishes, tattoo and makeup. The
 * game turns those on for the characters its customizer edits, whatever the
 * material's own features say.
 */
async function skin(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material> {
	const v = valuesOf(s, look);
	const has = (feature: string) => s.features.includes(feature);
	const read = async (name: string, kind: 'color' | 'normal' | 'gloss' = 'color') => {
		const file = v.file(name);
		return file ? lib.texture(file, kind) : null;
	};
	const tone = v.rgb('FinalSkinTone');
	const source = v.rgb('SourceAverageColor');
	const toned = !!tone && !!source && (!!look || has('TONE_ADJUSTMENT'));
	const custom = !!look || has('CUSTOMISATION_ADVANCED');
	const freckled = custom && v.num('FrecklesOpacity', 0) + v.num('SunSpotsOpacity', 0) > 0;
	const opacityOf = (n: number) =>
		new THREE.Vector4(
			v.num(`Makeup${n}OpacityR`, 1),
			v.num(`Makeup${n}OpacityG`, 1),
			v.num(`Makeup${n}OpacityB`, 1),
			v.num(`Makeup${n}CavityWeight`, 0)
		);
	const painted = [1, 2, 3].filter((n) => {
		const o = opacityOf(n);
		return custom && Math.max(o.x, o.y, o.z) > 0;
	});
	const normalFile = v.file('TexSlot2');
	const bumpy = !!normalFile && isNormal(normalFile);
	const [map, normal, gloss, spec, toneMask, blemishMask, blemishId, tattoo, ...masks] = await Promise.all([
		read('TexSlot1'),
		bumpy ? read('TexSlot2', 'normal') : null,
		bumpy && hasGloss(normalFile) ? read('TexSlot2', 'gloss') : null,
		has('SPECULAR_MAP') || custom ? read('TexSlot4') : null,
		toned ? read('TexSlot7') : null,
		freckled ? read('TexSlot5') : null,
		freckled ? read('TexSlot10') : null,
		custom ? read('TexSlot9') : null,
		...painted.map((n) => read(`TexSlot${12 + n}`))
	]);
	const layers = painted.map((n, i) => ({ n, mask: masks[i] })).filter((l) => l.mask);

	// The side in the light casts the shadow: by three's default, the side away
	// from it, the underside of the jaw would still be lit.
	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), metalness: 0, roughness: 1, shadowSide: THREE.FrontSide });
	m.map = map ?? WHITE;
	m.normalMap = normal;
	const defines = [
		toned ? 'SC_TONE' : '',
		toneMask ? 'SC_TONE_MASK' : '',
		gloss ? 'SC_GLOSS' : '',
		spec ? 'SC_SPEC' : '',
		blemishMask && blemishId ? 'SC_BLEMISH' : '',
		tattoo ? 'SC_TATTOO' : '',
		layers.length ? 'SC_MAKEUP' : ''
	].filter(Boolean);
	const uniforms: Record<string, THREE.IUniform> = {
		uTone: { value: tone ?? new THREE.Color(1, 1, 1) },
		uToneSource: { value: source ?? new THREE.Color(1, 1, 1) },
		uToneDetail: { value: v.num('SourceDetail', 1) },
		uToneMask: { value: toneMask },
		uSkinF0: { value: color(s.specular) },
		uSkinGloss: { value: (s.shininess / 255) * 0.8 },
		uGlossMap: { value: gloss },
		uSpecMap: { value: spec },
		uBlemishMask: { value: blemishMask },
		uBlemishId: { value: blemishId },
		// Amount and opacity of freckles, then of sun spots.
		uFreckles: { value: new THREE.Vector2(v.num('FrecklesAmount', 0), v.num('FrecklesOpacity', 0)) },
		uSunSpots: { value: new THREE.Vector2(v.num('SunSpotsAmount', 0), v.num('SunSpotsOpacity', 0)) },
		uTattooMap: { value: tattoo },
		uTattooTiles: { value: tilesOf(v, 'Tattoo') },
		// Hue rotation, age, mirror.
		uTattoo: { value: new THREE.Vector3(v.num('TattooHueRotation', 0), v.num('TattooAge', 0), v.num('TattooMirror', 0)) }
	};
	const perColour = (n: number, name: string, fallback: number) =>
		new THREE.Vector3(...(['R', 'G', 'B'].map((c) => v.num(`Makeup${n}${name}${c}`, fallback)) as [number, number, number]));
	layers.forEach(({ n, mask }, i) => {
		uniforms[`uMakeupMap${i}`] = { value: mask };
		uniforms[`uMakeupTiles${i}`] = { value: tilesOf(v, `Makeup${n}`) };
		uniforms[`uMakeupOpacity${i}`] = { value: opacityOf(n) };
		uniforms[`uMakeupColour${i}`] = { value: ['R', 'G', 'B'].map((c) => v.rgb(`Makeup${n}Diffuse${c}`) ?? new THREE.Color(0.5, 0.5, 0.5)) };
		uniforms[`uMakeupSmooth${i}`] = { value: perColour(n, 'Smoothness', 0.5) };
		uniforms[`uMakeupMetal${i}`] = { value: perColour(n, 'Metalness', 0) };
	});
	m.customProgramCacheKey = () => `skin-${layers.length}-${defines.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, uniforms);
		// Skin must not shadow itself where its light bleeds past the edge.
		const bias = 'spotLightShadows[ i ].shadowNormalBias';
		shader.vertexShader = patchChunk(shader.vertexShader, 'shadowmap_vertex', bias, `( ${bias} + ${SKIN_SHADOW_LIFT} )`);
		shader.fragmentShader = withF0(
			shader.fragmentShader
				.replace(
					'#include <common>',
					`#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}uniform vec3 uTone, uToneSource, uSkinF0, uTattoo;
uniform float uToneDetail, uSkinGloss;
uniform vec2 uFreckles, uSunSpots;
uniform vec4 uTattooTiles;
uniform sampler2D uToneMask, uGlossMap, uSpecMap, uBlemishMask, uBlemishId, uTattooMap;
${layers
	.map(
		(_, i) => `uniform sampler2D uMakeupMap${i};
uniform vec4 uMakeupTiles${i}, uMakeupOpacity${i};
uniform vec3 uMakeupColour${i}[ 3 ], uMakeupSmooth${i}, uMakeupMetal${i};`
	)
	.join('\n')}
vec3 skinF0;
float skinGloss;${SKIN_GLSL}`
				)
				.replace(
					'#include <map_fragment>',
					`#include <map_fragment>
#ifdef SC_TONE
vec2 toneMask = vec2( 1.0 );
#ifdef SC_TONE_MASK
toneMask = texture2D( uToneMask, vMapUv ).rg;
#endif
diffuseColor.rgb = skinTone( diffuseColor.rgb, toneMask );
#endif
#ifdef SC_BLEMISH
vec2 spots = texture2D( uBlemishMask, vMapUv ).rg;
vec2 spotIds = texture2D( uBlemishId, vMapUv ).rg;
float dark = 1.0 - clamp( ( skinLum( diffuseColor.rgb ) - 0.004 ) / 0.396, 0.0, 1.0 );
diffuseColor.rgb = blemish( diffuseColor.rgb, uFreckles, spots.r, spotIds.r, dark );
diffuseColor.rgb = blemish( diffuseColor.rgb, uSunSpots, spots.g, spotIds.g, dark );
#endif
#ifdef SC_TATTOO
diffuseColor.rgb *= tattooInk( vMapUv );
#endif
skinGloss = uSkinGloss;
#ifdef SC_GLOSS
skinGloss *= texture2D( uGlossMap, vMapUv ).g;
#endif
vec3 skinSpec = vec3( 1.0 );
#ifdef SC_SPEC
skinSpec = texture2D( uSpecMap, vMapUv ).rgb;
#endif
skinF0 = uSkinF0 * skinSpec;
#ifdef SC_MAKEUP
SkinValues made = SkinValues( diffuseColor.rgb, skinF0, skinGloss );
float cavity = skinLum( skinSpec );
vec2 paintUv;
${layers
	.map(
		(_, i) => `paintUv = skinTile( vMapUv, uMakeupTiles${i}, 0.0 );
makeup( made, texture2D( uMakeupMap${i}, paintUv ), paintUv, cavity, uMakeupOpacity${i}, uMakeupColour${i}, uMakeupSmooth${i}, uMakeupMetal${i} );`
	)
	.join('\n')}
diffuseColor.rgb = made.color;
skinF0 = made.f0;
skinGloss = made.gloss;
#endif`
				)
				.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - clamp( skinGloss, 0.0, 1.0 );')
				.replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>${SKIN_LIGHT_GLSL}`)
				.replace(IBL_LINE, SPECULAR_ONLY_IBL),
			'skinF0'
		);
	};
	return m;
}

/** An eyeball, or one of the thin sheets in front of it. */
async function eye(lib: Library, s: SubMaterialInfo, look?: PartLook): Promise<THREE.Material> {
	const v = valuesOf(s, look);
	const normalFile = v.file('TexSlot2');
	const normal = normalFile && isNormal(normalFile) ? await lib.texture(normalFile, 'normal') : null;
	if (s.features.includes('EYE_SPECULAR_OVERLAY')) {
		// Black adds nothing but the highlight.
		const film = new THREE.MeshPhysicalMaterial({ color: 0, metalness: 0, roughness: 0.15, ior: 1.61 });
		film.normalMap = normal;
		film.onBeforeCompile = (shader) => {
			shader.fragmentShader = shader.fragmentShader.replace(IBL_LINE, SPECULAR_ONLY_IBL);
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
		shader.uniforms.uIris = { value: iris ?? new THREE.Color(0.5, 0.5, 0.5) };
		shader.uniforms.uEyeF0 = { value: f0 };
		shader.fragmentShader = withF0(
			shader.fragmentShader
				.replace('#include <common>', '#include <common>\nuniform vec3 uIris, uEyeF0;')
				.replace(
					'#include <map_fragment>',
					`#ifdef USE_MAP
vec4 eyeTex = texture2D( map, vMapUv );
diffuseColor.rgb *= mix( clamp( 2.0 * uIris * eyeTex.rgb, 0.0, 1.0 ), eyeTex.rgb, pow( 1.0 - eyeTex.a, 8.0 ) );
#endif`
				)
				.replace(IBL_LINE, SPECULAR_ONLY_IBL),
			'uEyeF0'
		);
	};
	return m;
}

async function organic(lib: Library, s: SubMaterialInfo): Promise<THREE.Material> {
	const albedo = slot(s, 'TexSlot10') ?? slot(s, 'TexSlot3');
	const m = new THREE.MeshPhysicalMaterial({ color: color(s.diffuse), metalness: 0, roughness: 1 });
	if (albedo) m.map = await lib.texture(albedo.file, 'color');
	const nrm = slot(s, 'TexSlot2');
	if (nrm && isNormal(nrm.file)) {
		m.normalMap = await lib.texture(nrm.file, 'normal');
		if (hasGloss(nrm.file)) m.roughnessMap = await lib.texture(nrm.file, 'gloss');
	}
	const param = (k: string) => s.params.find(([key]) => key === k)?.[1];
	const transmittance = (param('TransmittanceColor') ?? '').split(',').map(Number);
	if (s.features.includes('TRANSMITTANCE_LIGHTING') && transmittance.length === 3 && transmittance.every(Number.isFinite)) {
		m.emissive = color(transmittance as [number, number, number]).multiplyScalar(0.35);
	}
	const f0 = color(s.specular);
	const glossMul = s.shininess / 255;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, { uF0: { value: f0 }, uGlossMul: { value: glossMul } });
		shader.fragmentShader = withF0(
			shader.fragmentShader
				.replace('#include <common>', '#include <common>\nuniform vec3 uF0;\nuniform float uGlossMul;')
				.replace(
					'#include <roughnessmap_fragment>',
					m.roughnessMap
						? 'float roughnessFactor = 1.0 - texture2D( roughnessMap, vRoughnessMapUv ).g * uGlossMul;'
						: 'float roughnessFactor = 1.0 - uGlossMul;'
				)
				.replace(IBL_LINE, SPECULAR_ONLY_IBL),
			'uF0'
		);
	};
	return m;
}

interface ResolvedLayer {
	diff: THREE.Texture | null;
	/** Normal X, Y in R, G; gloss in B (`normal_gloss`). */
	normalGloss: THREE.Texture | null;
	color: THREE.Color;
	f0: THREE.Color;
	/** 0..1, times the texture gloss. */
	gloss: number;
	tiling: number;
	/** Lighting-model weights: x cloth (ShadingModel 4), y clear coat (1, 3). */
	model: THREE.Vector2;
	/** The layer's own material; missing for an empty slot or unread file. */
	sub?: SubMaterialInfo;
	/** The palette replaced `f0`, so the layer's specular map plays no part. */
	paletteF0?: boolean;
}

/**
 * The game's G-buffer flags ShadingModel 4 layers for its cloth lighting and
 * 1 / 3 for a second lighting model that the `_clearcoat` layers use; drawn
 * here as three's sheen and clear coat (approximations: the game's deferred
 * lighting for them has not been read).
 */
function shadingModel(sub: SubMaterialInfo): THREE.Vector2 {
	const sm = Number(sub.params.find(([k]) => k === 'ShadingModel')?.[1] ?? 0);
	return new THREE.Vector2(sm === 4 ? 1 : 0, sm === 1 || sm === 3 ? 1 : 0);
}

/**
 * What the MatLayer TintColor and a palette entry tint, by the layer's
 * `TintMode`: 1 the colour, 2 the specular, 0 both (the game's layer
 * packer; the same split sets the shader's palette flags 4 and 8).
 */
function tintTargets(sub: SubMaterialInfo): { color: boolean; spec: boolean } {
	const mode = Number(sub.params.find(([k]) => k === 'TintMode')?.[1] ?? 0);
	return { color: mode !== 2, spec: mode !== 1 };
}

/**
 * The TintColor's effect on a specular-tinted layer: cloth (ShadingModel 4)
 * takes it as is; a metal (specular above 0.25) takes only its hue, scaled
 * to a brightest channel of 1; anything else is left untinted.
 */
function specTint(sub: SubMaterialInfo, tint: THREE.Color): THREE.Color {
	if (shadingModel(sub).x > 0) return tint.clone();
	const peak = Math.max(tint.r, tint.g, tint.b);
	if (Math.max(...sub.specular) > 0.25 && peak > 0) return tint.clone().multiplyScalar(1 / peak);
	return new THREE.Color(1, 1, 1);
}

/** `parent`: the LayerBlend submaterial, whose Diffuse multiplies every layer's. */
async function resolveLayer(lib: Library, l: LayerInfo | undefined, palette?: Palette, parent?: SubMaterialInfo): Promise<ResolvedLayer> {
	// An empty slot, as the game's packer fills it: white, no specular, no gloss.
	const fallback: ResolvedLayer = {
		diff: null,
		normalGloss: null,
		color: new THREE.Color(1, 1, 1),
		f0: new THREE.Color(0, 0, 0),
		gloss: 0,
		tiling: 1,
		model: new THREE.Vector2()
	};
	if (!l) return fallback;
	const mtl = await lib.material(l.path);
	const sub = mtl?.submaterials.find((s) => s.name === l.submaterial) ?? mtl?.submaterials[0];
	if (!sub) return { ...fallback, color: color(l.tint) };
	const diffSlot = slot(sub, 'TexSlot1');
	const nrmSlot = slot(sub, 'TexSlot2');
	const entry = l.palette_tint >= 1 && l.palette_tint <= 3 ? palette?.entries[l.palette_tint - 1] : undefined;
	const tints = tintTargets(sub);
	const tint = color(l.tint);
	const layerColor = color(sub.diffuse);
	if (parent) layerColor.multiply(color(parent.diffuse));
	if (tints.color) layerColor.multiply(tint);
	if (entry && tints.color) layerColor.multiply(srgb(entry.tint));
	const f0 = color(sub.specular);
	if (tints.spec) f0.multiply(specTint(sub, tint));
	const layerTiling = Number(sub.params.find(([k]) => k === 'LayerTiling')?.[1] ?? 1) || 1;
	return {
		diff: diffSlot ? await lib.texture(diffSlot.file, 'color') : null,
		normalGloss: nrmSlot ? await lib.texture(nrmSlot.file, 'normal_gloss') : null,
		color: layerColor,
		f0: entry && tints.spec ? srgb(entry.spec) : f0,
		gloss: Math.min(1, (sub.shininess / 255) * l.gloss_mult) * (entry ? entry.gloss / 255 : 1),
		tiling: (l.uv_tiling || 1) * layerTiling,
		model: shadingModel(sub),
		sub,
		paletteF0: !!entry && tints.spec
	};
}

/** A map's average brightness, linear, from its smallest mip. */
async function meanBrightness(lib: Library, file: string): Promise<number> {
	const tex = await lib.texture(file, 'color', 4);
	const mips = tex?.mipmaps as unknown as { data: Uint8Array }[] | undefined;
	const px = mips?.at(-1)?.data;
	if (!tex || !px) return 1;
	const c = new THREE.Color().setRGB(px[0] / 255, px[1] / 255, px[2] / 255, tex.colorSpace === THREE.SRGBColorSpace ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace);
	return (c.r + c.g + c.b) / 3;
}

/** What a HardSurface layer adds to `ResolvedLayer`. */
interface SurfaceLayer extends ResolvedLayer {
	/** Sampled specular map; without one its average is already in `f0`. */
	spec: THREE.Texture | null;
	specMean: number;
	/** R colour, G and A normal, B gloss, each neutral at 0.5. */
	detail: THREE.Texture | null;
	detailTiling: number;
	/** Strengths: x colour, y normal, z gloss. */
	detailAmount: THREE.Vector3;
}

async function surfaceLayer(lib: Library, s: SubMaterialInfo, l: LayerInfo, room: Room, palette?: Palette): Promise<SurfaceLayer> {
	// Without the submaterial: this shader never reads its Diffuse, which is
	// a near-black leftover on most hulls.
	const base = await resolveLayer(lib, l, palette);
	const num = (k: string, fallback: number) => {
		const v = Number(base.sub?.params.find(([key]) => key === k)?.[1] ?? fallback);
		return Number.isFinite(v) ? v : fallback;
	};
	const specFile = base.sub ? slot(base.sub, 'TexSlot6')?.file : undefined;
	const sampled = s.features.includes('USE_SPECULAR_MAPS');
	const spec = sampled ? await ifRoom(lib, room, specFile) : null;
	// The average stands in for the map in the layer's own colours only.
	const specMean = specFile && !spec ? await meanBrightness(lib, specFile) : 1;
	if (sampled || !base.paletteF0) base.f0.multiplyScalar(specMean);
	const detailTiling = num('DetailTiling', 1);
	const detailFile = base.sub && s.features.includes('USE_DETAIL_MAPS') && detailTiling > 0 ? slot(base.sub, 'TexSlot7')?.file : undefined;
	return {
		...base,
		spec,
		specMean,
		detail: await ifRoom(lib, room, detailFile),
		detailTiling,
		detailAmount: new THREE.Vector3(num('DetailDiffuse', 0.5), num('DetailBump', 0.5), num('DetailGloss', 0.5))
	};
}

/** A layer's surface where it is worn (WearDiffuseColor x WearTint, WearSpecularColor, WearGlossiness x WearGloss). */
function ownWearColours(sub: SubMaterialInfo, l: LayerInfo, layer: SurfaceLayer): SurfaceLayer {
	const rgb = (k: string, fallback: number) => {
		const v = (sub.params.find(([key]) => key === k)?.[1] ?? '').split(',').map(Number);
		return v.length >= 3 && v.every(Number.isFinite) ? color([v[0], v[1], v[2]]) : new THREE.Color(fallback, fallback, fallback);
	};
	const gloss = Number(sub.params.find(([key]) => key === 'WearGlossiness')?.[1] ?? 0.1);
	return {
		...layer,
		color: rgb('WearDiffuseColor', 1).multiply(color(l.wear_tint)),
		f0: rgb('WearSpecularColor', 0.04).multiplyScalar(layer.specMean),
		gloss: Math.min(1, (Number.isFinite(gloss) ? gloss : 0.1) * l.wear_gloss)
	};
}

/** Whether every texel has red equal to green: a one-channel map, decoded as grey. */
function isGrey(tex: THREE.Texture | null): boolean {
	const px = (tex?.mipmaps as unknown as { data: Uint8Array }[] | undefined)?.[0]?.data ?? (tex?.image as { data?: Uint8Array } | undefined)?.data;
	if (!px) return false;
	for (let i = 0; i < px.length; i += 4) if (px[i] !== px[i + 1]) return false;
	return true;
}

async function hardSurface(lib: Library, s: SubMaterialInfo, palette?: Palette): Promise<THREE.Material> {
	const has = (feature: string) => s.features.includes(feature);
	const param = (list: SubMaterialInfo | undefined, k: string, fallback: number) => {
		const v = Number(list?.params.find(([key]) => key === k)?.[1] ?? fallback);
		return Number.isFinite(v) ? v : fallback;
	};
	const layer = (name: string) => s.layers.find((l) => l.name === name);
	const primaryInfo = layer('Primary') ?? s.layers[0];
	const wearBase = param(s, 'WearBlendBase', 0);
	const wearInfo = has('WEAR_LAYER') && wearBase > 0 ? layer('Wear') : undefined;
	const secondInfo = has('SECONDARY_LAYER') ? layer('Secondary') : undefined;
	// Large maps on the second UV set, which the models do not carry.
	const ownUv = !has('USE_UV2_FOR_MACRO_MAPS');
	const aoFile = ownUv && has('MACRO_AO_MAP') ? slot(s, 'TexSlot1')?.file : undefined;
	const macroSlot = ownUv ? slot(s, 'TexSlot3') : undefined;
	const macroFile = macroSlot && isNormal(macroSlot.file) ? macroSlot.file : undefined;
	const gradientFile = has('IRIDESCENCE') ? slot(s, 'TexSlot10')?.file : undefined;

	// Of the 13 samplers there are (see `layerBlend`), what gives the surface
	// its look comes first; specular, detail and breakup maps share the rest.
	const reserved = [true, true, wearBase > 0, wearInfo, wearInfo, secondInfo, secondInfo, secondInfo, aoFile, macroFile, gradientFile, has('STENCIL_MAP')];
	const room: Room = { left: 13 - reserved.filter(Boolean).length };
	const primary = await surfaceLayer(lib, s, primaryInfo, room, palette);
	const stencil = await loadStencil(lib, s, palette, room);

	const maskFile = wearBase > 0 && primary.sub ? slot(primary.sub, 'TexSlot8')?.file : undefined;
	const mask = maskFile ? await lib.texture(maskFile, 'color') : null;
	const wearLayer = wearInfo && mask ? await surfaceLayer(lib, s, wearInfo, room, palette) : null;
	// Without a wear layer the primary wears itself: its own textures in the
	// layer's wear colours.
	const ownWear = mask && !has('WEAR_LAYER') && primary.sub ? ownWearColours(primary.sub, primaryInfo, primary) : null;
	const wear = wearLayer ?? ownWear;
	// Paint (2, 3) shows wear only past its primer, cloth (4) past a quarter.
	const model = param(primary.sub, 'ShadingModel', 0);
	const wearStart = model === 2 || model === 3 ? 0.5 : model === 4 ? 0.25 : 0;

	// The second layer never takes palette colours.
	const second = secondInfo ? await surfaceLayer(lib, s, secondInfo, room) : null;
	const heightFile = second?.sub ? slot(second.sub, 'TexSlot8')?.file : undefined;
	const height = heightFile ? await lib.texture(heightFile, 'color') : null;

	const ao = aoFile ? await lib.texture(aoFile, 'color') : null;
	const macro = macroFile ? await lib.texture(macroFile, 'normal_gloss') : null;
	const gradient = gradientFile ? await lib.texture(gradientFile, 'color') : null;

	const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
	Object.assign(m, { defaultAttributeValues: { scColor: [1, 1, 1, 1] } });
	m.map = primary.diff ?? WHITE;
	m.normalMap = primary.normalGloss ?? FLAT_GLOSS;
	const layers = [primary, wear, second].filter((l) => l !== null);
	if (layers.some((l) => l.model.x > 0)) {
		m.sheen = 1;
		m.sheenRoughness = 0.6;
	}
	if (layers.some((l) => l.model.y > 0)) {
		m.clearcoat = 1;
		m.clearcoatRoughness = 0.08;
	}
	if (s.alpha_test > 0) m.alphaTest = s.alpha_test;
	if (s.opacity < 1) {
		m.transparent = true;
		m.opacity = s.opacity;
	}

	const defines = [
		primary.spec ? 'SC_SPEC0' : '',
		primary.detail ? 'SC_DETAIL0' : '',
		wear ? 'SC_WEAR' : '',
		ownWear ? 'SC_OWN_WEAR' : '',
		wearLayer?.spec ? 'SC_SPEC1' : '',
		wearLayer?.detail ? 'SC_DETAIL1' : '',
		second ? 'SC_SECOND' : '',
		second?.spec ? 'SC_SPEC2' : '',
		second?.detail ? 'SC_DETAIL2' : '',
		param(s, 'WearMasksSecondaryLayer', 0) > 0 ? 'SC_WEAR_MASKS_SECOND' : '',
		...(stencil?.defines ?? []),
		gradient ? 'SC_IRIDESCENCE' : '',
		has('VERTCOLORS') ? 'SC_VERTEX_WEAR' : '',
		ao ? 'SC_AO' : '',
		macro ? 'SC_MACRO' : '',
		macro && macroFile && hasGloss(macroFile) ? 'SC_MACRO_GLOSS' : ''
	].filter(Boolean);
	m.customProgramCacheKey = () => `hardSurface-${defines.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, {
			...Object.fromEntries(
				[primary, wear, second].flatMap((l, i) => l === null ? [] : [
					[`uColor${i}`, { value: l.color }],
					[`uF0${i}`, { value: l.f0 }],
					[`uGloss${i}`, { value: l.gloss }],
					[`uTile${i}`, { value: l.tiling }],
					[`uModel${i}`, { value: l.model }],
					[`uSpec${i}`, { value: l.spec }],
					[`uDetail${i}`, { value: l.detail }],
					[`uDetailTile${i}`, { value: l.detailTiling }],
					[`uDetailAmount${i}`, { value: l.detailAmount }]
				])
			),
			...stencil?.uniforms,
			uWearDiff: { value: wear?.diff ?? WHITE },
			uWearNG: { value: wear?.normalGloss ?? FLAT_GLOSS },
			uSecondDiff: { value: second?.diff ?? WHITE },
			uSecondNG: { value: second?.normalGloss ?? FLAT_GLOSS },
			uSecondHeight: { value: height ?? WHITE },
			// Height bias, softness of the primary and the second layer, whether
			// the height map holds a spread in green.
			uSecond: {
				value: new THREE.Vector4(
					param(s, 'SecondaryLayerHeightBias', 0),
					param(primary.sub, 'WearDirtBlendFalloff', 0.5),
					param(second?.sub, 'WearDirtBlendFalloff', 0.5),
					height && !isGrey(height) ? 1 : 0
				)
			},
			uIridescence: { value: gradient },
			// Frequency along U and V, strength.
			uIridescent: { value: new THREE.Vector3(param(s, 'IridescenceThicknessU', 1), param(s, 'IridescenceThicknessV', 1), param(s, 'IridescenceStrength', 1)) },
			uWearMask: { value: mask },
			// Amount, softness, start.
			uWear: { value: new THREE.Vector3(wearBase, param(primary.sub, 'WearDirtBlendFalloff', 0.5), wearStart) },
			uMacroAO: { value: ao },
			uMacroNG: { value: macro },
			uMacroTile: { value: param(s, 'MacroTiling', 1) || 1 }
		});
		shader.vertexShader = shader.vertexShader
			.replace('#include <common>', '#include <common>\nattribute vec4 scColor;\n// Alpha: guards from wear. Blue: ambient occlusion.\nvarying vec2 vScVertex;')
			.replace('#include <uv_vertex>', '#include <uv_vertex>\nvScVertex = scColor.ab;');
		const layerUniforms = (i: number) => `uniform vec3 uColor${i}, uF0${i}, uDetailAmount${i};
uniform float uGloss${i}, uTile${i}, uDetailTile${i};
uniform vec2 uModel${i};
#ifdef SC_SPEC${i}
uniform sampler2D uSpec${i};
#endif
#ifdef SC_DETAIL${i}
uniform sampler2D uDetail${i};
#endif`;
		/** One layer's values into the `SurfaceValues` called `v`. */
		const readLayer = (i: number, v: string, diff: string, ng: string) => `vec2 uv${i} = vMapUv * uTile${i};
vec4 diff${i} = texture2D( ${diff}, uv${i} );
vec4 ng${i} = texture2D( ${ng}, uv${i} );
SurfaceValues ${v} = SurfaceValues( diff${i}.rgb * uColor${i}, uF0${i}, ng${i}.b * uGloss${i}, ng${i}.rg * 2.0 - 1.0, uModel${i} );
#ifdef SC_SPEC${i}
${v}.f0 *= texture2D( uSpec${i}, uv${i} ).rgb;
#endif
#ifdef SC_DETAIL${i}
addDetail( ${v}, texture2D( uDetail${i}, uv${i} * uDetailTile${i} ), uDetailAmount${i} );
#endif`;
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				`#include <common>
${defines.map((d) => `#define ${d}\n`).join('')}${layerUniforms(0)}
#ifdef SC_WEAR
${layerUniforms(1)}
#ifndef SC_OWN_WEAR
uniform sampler2D uWearDiff, uWearNG;
#endif
uniform sampler2D uWearMask;
// The game's CalcBlendAlpha: how much of the wear layer shows where the
// primary layer's mask is \`mask\`, for a wear \`amount\`.
float wearAlpha( float mask, float amount, float softness ) {
	float slope = clamp( 2.0 * amount, 0.0, 1.0 );
	float m = mask * ( 1.0 - 1.0 / 255.0 - 0.001 ) + 1.0 / 255.0 + 0.001;
	float inAlpha = clamp( mix( m / max( slope, 1.0 / 255.0 ), m * slope + 1.0 - slope, softness ), 0.0, 1.0 );
	float outAlpha = 1.0 + ( mask * mask - 1.0 ) * clamp( 2.0 * amount - 1.0, 0.0, 1.0 );
	return 1.0 - inAlpha * outAlpha;
}
#endif
#ifdef SC_SECOND
${layerUniforms(2)}
uniform sampler2D uSecondDiff, uSecondNG, uSecondHeight;
uniform vec4 uSecond;
// How far a height range, middle and half width, reaches above \`level\`.
float weightAbove( vec2 range, float level ) {
	float beyond = max( range.x + range.y - max( range.x - range.y, level ), 0.0 );
	return beyond * clamp( beyond / ( 2.0 * range.y ), 0.0, 1.0 );
}
#endif
#ifdef SC_IRIDESCENCE
uniform sampler2D uIridescence;
uniform vec3 uIridescent;
#endif${STENCIL_GLSL}
#ifdef SC_AO
uniform sampler2D uMacroAO;
#endif
#ifdef SC_MACRO
uniform sampler2D uMacroNG;
#endif
uniform float uMacroTile;
varying vec2 vScVertex;
uniform vec3 uWear;
struct SurfaceValues {
	vec3 color;
	vec3 f0;
	float gloss;
	vec2 normal;
	vec2 model;
};
SurfaceValues surf;
vec2 macroNormal;
${NORMAL_GLSL}
void addDetail( inout SurfaceValues v, vec4 texel, vec3 amount ) {
	vec4 d = texel * 2.0 - 1.0;
	v.color = clamp( v.color * ( 1.0 + d.r * amount.x ), 0.0, 1.0 );
	v.gloss = clamp( v.gloss * ( 1.0 + d.b * amount.z ), 0.0, 1.0 );
	v.normal = addNormal( unitNormal( v.normal ), unitNormal( d.ga * amount.y ) ).xy;
}`
			)
			.replace(
				'#include <map_fragment>',
				`${readLayer(0, 'first', 'map', 'normalMap')}
surf = first;
#ifdef USE_ALPHATEST
diffuseColor.a *= diff0.a;
#endif
float wearAmount = uWear.x;
#ifdef SC_VERTEX_WEAR
wearAmount -= vScVertex.x * 0.95;
#endif
wearAmount = clamp( wearAmount, 0.0, 1.0 );
float worn = 0.0;
#ifdef SC_STENCIL
StencilValues stencil = readStencil( vMapUv, wearAmount );
surf.color = surf.color * ( 1.0 - stencil.alpha ) + stencil.color;
#ifdef SC_STICKER
surf.f0 = surf.f0 * ( 1.0 - stencil.alpha ) + stencil.f0;
surf.gloss = surf.gloss * ( 1.0 - stencil.alpha ) + stencil.gloss;
#endif
#endif
#ifdef SC_WEAR
worn = wearAlpha( texture2D( uWearMask, uv0 ).r, wearAmount, uWear.y );
worn = clamp( ( worn - uWear.z ) / ( 1.0 - uWear.z ), 0.0, 1.0 );
#ifdef SC_OWN_WEAR
SurfaceValues under = SurfaceValues( diff0.rgb * uColor1, uF01, ng0.b * uGloss1, ng0.rg * 2.0 - 1.0, uModel1 );
#ifdef SC_SPEC0
under.f0 *= texture2D( uSpec0, uv0 ).rgb;
#endif
#ifdef SC_DETAIL0
addDetail( under, texture2D( uDetail0, uv0 * uDetailTile0 ), uDetailAmount0 );
#endif
#else
${readLayer(1, 'under', 'uWearDiff', 'uWearNG')}
#endif
surf.color = mix( surf.color, under.color, worn );
surf.f0 = mix( surf.f0, under.f0, worn );
surf.gloss = mix( surf.gloss, under.gloss, worn );
surf.normal = mix( surf.normal, under.normal, worn );
surf.model = mix( surf.model, under.model, worn );
#endif
#ifdef SC_SECOND
{
	${readLayer(2, 'over', 'uSecondDiff', 'uSecondNG')}
	float raise = wearAmount + uSecond.x;
	#ifdef SC_WEAR_MASKS_SECOND
	raise *= worn;
	#endif
	// Each layer is a height with a spread; the higher one shows.
	vec2 high = texture2D( uSecondHeight, uv2 ).rg;
	float spread = min( high.g * 0.5 * uSecond.w + 0.25 * uSecond.z, min( high.r, 1.0 - high.r ) );
	vec2 firstRange = vec2( 1.0, max( 0.25 * uSecond.y, 0.001 ) );
	vec2 overRange = vec2( high.r + raise, max( spread, 0.001 ) );
	float level = max( firstRange.x - firstRange.y, overRange.x - overRange.y );
	float overWeight = weightAbove( overRange, level );
	float shown = overWeight / max( overWeight + weightAbove( firstRange, level ), 1e-6 );
	surf.color = mix( surf.color, over.color, shown );
	surf.f0 = mix( surf.f0, over.f0, shown );
	surf.gloss = mix( surf.gloss, over.gloss, shown );
	surf.normal = mix( surf.normal, over.normal, shown );
	surf.model = mix( surf.model, over.model, shown );
}
#endif
#ifdef SC_VERTEX_WEAR
surf.color *= vScVertex.y;
surf.f0 *= vScVertex.y;
#endif
#ifdef SC_AO
vec3 macroAO = texture2D( uMacroAO, vMapUv * uMacroTile ).rgb;
surf.color *= macroAO;
surf.f0 *= macroAO;
#endif
macroNormal = vec2( 0.0 );
#ifdef SC_MACRO
vec3 macroNG = texture2D( uMacroNG, vMapUv * uMacroTile ).rgb;
macroNormal = macroNG.rg * 2.0 - 1.0;
#ifdef SC_MACRO_GLOSS
surf.gloss *= macroNG.b;
#endif
#endif
diffuseColor.rgb *= surf.color;`
			)
			.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - surf.gloss;')
			.replace(IBL_LINE, SPECULAR_ONLY_IBL);
		shader.fragmentShader = patchChunk(
			shader.fragmentShader,
			'normal_fragment_maps',
			MAP_N_LINE,
			'vec3 mapN = addNormal( unitNormal( macroNormal ), unitNormal( surf.normal ) );',
			`#ifdef SC_IRIDESCENCE
{
	// The reflection's colour runs along the gradient with the angle between
	// view and surface; 0.25 in the picture changes nothing.
	vec3 toEye = normalize( vViewPosition );
	vec2 eye = vec2( dot( normalize( tbn[ 0 ] ), toEye ), dot( normalize( tbn[ 1 ] ), toEye ) );
	vec2 at = abs( 1.0 - abs( eye - mapN.xy ) ) * uIridescent.xy;
	vec2 edge = 0.5 / vec2( textureSize( uIridescence, 0 ) );
	vec3 tint = ( textureLod( uIridescence, clamp( at, edge, 1.0 - edge ), 0.0 ).rgb - 0.25 ) * uIridescent.z * 3.0 + 1.0;
	surf.f0 = clamp( surf.f0 * tint, 0.0, 1.0 );
}
#endif`
		);
		shader.fragmentShader = withF0(
			shader.fragmentShader,
			'surf.f0 * ( 1.0 - surf.model.x )',
			`#ifdef USE_SHEEN
material.sheenColor = surf.model.x * sqrt( surf.color ) * 0.5;
#endif
#ifdef USE_CLEARCOAT
material.clearcoat = surf.model.y;
#endif`
		);
	};
	return m;
}

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;
/** A flat `normal_gloss` texel: normal (0, 0), gloss 1. */
const FLAT_GLOSS = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
FLAT_GLOSS.needsUpdate = true;
const BLACK = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
BLACK.needsUpdate = true;

async function layerBlend(lib: Library, s: SubMaterialInfo, palette?: Palette): Promise<THREE.Material> {
	// Layers sit in the slot their name gives (BaseLayer1-4); a slot no layer
	// names holds the packer's empty layer, matte white (the Horizon helmet's
	// parts material names two; its blend-map black, slot 4, is white in game).
	const named = [1, 2, 3, 4].map((n) => s.layers.find((l) => l.name === `BaseLayer${n}`));
	if (!named.some(Boolean)) named[0] = s.layers[0];
	const neutral = await resolveLayer(lib, undefined, palette);
	const layers = await Promise.all(named.map((l) => (l ? resolveLayer(lib, l, palette, s) : undefined)));
	const blendSlot = s.features.includes('BLEND_MAP') ? slot(s, 'TexSlot12') : undefined;
	const blend = blendSlot ? await lib.texture(blendSlot.file, 'color') : null;
	const decalSlot =
		s.features.includes('DECALS') && !s.features.includes('WEAR_DIRT_AO_VERTEX') ? slot(s, 'TexSlot9') : undefined;
	const decal = decalSlot ? await lib.texture(decalSlot.file, 'color') : null;
	if (decal) decal.wrapS = decal.wrapT = THREE.ClampToEdgeWrapping;
	const param = (k: string) => s.params.find(([key]) => key === k)?.[1];
	const decalGloss = Number(param('DiffuseDecalGloss') ?? 10) / 255;
	const decalSpec = (param('DiffuseDecalSpec') ?? '0.04,0.04,0.04').split(',').map(Number) as [number, number, number];
	const macroSlot = [slot(s, 'TexSlot3'), slot(s, 'TexSlot2')].find((t) => t && isNormal(t.file));
	// Packed with its gloss, which spares a sampler; a `_ddn` map has none.
	const macro = macroSlot ? await lib.texture(macroSlot.file, 'normal_gloss') : null;
	const macroGloss = macroSlot?.slot === 'TexSlot3' && hasGloss(macroSlot.file);
	const halSlot = slot(s, 'TexSlot13');
	const hal = halSlot ? await lib.texture(halSlot.file, 'color') : null;
	const hueLut = hal ? await lib.hueLut() : null;
	// Shader slots: the base drawn where the blend map is black (layer 4),
	// then the layers its R, G, B channels mix in (layers 1, 2, 3). Without a
	// blend map, layer 1 covers everything.
	const base = (blend ? layers[3] : (layers[0] ?? layers.find(Boolean))) ?? neutral;
	const byChannel = blend ? [0, 1, 2].map((i) => layers[i] ?? neutral) : [neutral, neutral, neutral];
	const slot4 = [base, ...byChannel];
	const pad = (i: number) => slot4[i];

	const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
	// Layer 1 rides on three's own samplers (map, normalMap); they also turn
	// on the UV varying and the tangent-space normal path. WebView2 allows 16
	// samplers per shader; three takes three (environment, its DFG table, one
	// shadow map), which leaves 13: 8 for the layers, the blend map, and the
	// optional decal sheet, macro normal, HueAoLum map and hue LUT.
	m.map = base.diff ?? WHITE;
	m.normalMap = base.normalGloss ?? FLAT_GLOSS;
	if (slot4.some((l) => l.model.x > 0)) {
		m.sheen = 1;
		m.sheenRoughness = 0.6;
	}
	if (slot4.some((l) => l.model.y > 0)) {
		m.clearcoat = 1;
		m.clearcoatRoughness = 0.08;
	}
	// Optional samplers are declared only where used; each variant needs its
	// own program cache key (three keys programs by this function's text).
	const variant = [hal && hueLut ? 'SC_HAL' : '', decal ? 'SC_DECAL' : '', macro ? 'SC_MACRO' : '', macro && macroGloss ? 'SC_MACRO_GLOSS' : ''].filter(Boolean);
	const defines = variant.map((d) => `#define ${d}\n`).join('');
	m.customProgramCacheKey = () => `layerBlend-${variant.join('-')}`;
	m.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, {
			uHal: { value: hal },
			uHueLut: { value: hueLut },
			uL1Diff: { value: pad(1).diff ?? WHITE },
			uL2Diff: { value: pad(2).diff ?? WHITE },
			uL3Diff: { value: pad(3).diff ?? WHITE },
			uL1NG: { value: pad(1).normalGloss ?? FLAT_GLOSS },
			uL2NG: { value: pad(2).normalGloss ?? FLAT_GLOSS },
			uL3NG: { value: pad(3).normalGloss ?? FLAT_GLOSS },
			uBlend: { value: blend ?? BLACK },
			// Channel weights (R, G, B): all off without a blend map.
			uBlendWeights: { value: new THREE.Vector3(...[1, 1, 1].map((w) => (blend ? w : 0))) },
			uBlendTile: { value: Number(param('BlendMapTiling') ?? 1) || 1 },
			// Per-layer values as separate uniforms (no uniform arrays).
			...Object.fromEntries(
				[0, 1, 2, 3].flatMap((i) => [
					[`uColor${i}`, { value: pad(i).color }],
					[`uF0${i}`, { value: pad(i).f0 }],
					[`uGloss${i}`, { value: pad(i).gloss }],
					[`uTile${i}`, { value: pad(i).tiling }],
					[`uModel${i}`, { value: pad(i).model }]
				])
			),
			uMacroNrm: { value: macro },
			uDecal: { value: decal },
			uDecalGloss: { value: decalGloss },
			uDecalSpec: { value: color(decalSpec) }
		});
		// Decal coordinates ride in the vertex colour: decode per vertex so the
		// interpolated pair maps the sheet across the triangle.
		shader.vertexShader = shader.vertexShader
			.replace(
				'#include <common>',
				`#include <common>
attribute vec4 scColor;
varying vec2 vDecalUv;`
			)
			.replace(
				'#include <uv_vertex>',
				`#include <uv_vertex>
vec3 dc = floor( scColor.rgb * 255.0 + 0.5 );
float dPacked = dc.r * 65536.0 + dc.g * 256.0 + dc.b;
float dU = floor( dPacked / 4096.0 );
vDecalUv = vec2( dU, dPacked - dU * 4096.0 ) / 4095.0 * 4.0 - 0.5;`
			);
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				`#include <common>
${defines}uniform sampler2D uL1Diff, uL2Diff, uL3Diff, uL1NG, uL2NG, uL3NG, uBlend;
#ifdef SC_DECAL
uniform sampler2D uDecal;
#endif
#ifdef SC_MACRO
uniform sampler2D uMacroNrm;
vec3 macroNG;
#endif
uniform vec3 uBlendWeights, uDecalSpec;
uniform vec3 uColor0, uColor1, uColor2, uColor3, uF00, uF01, uF02, uF03;
uniform float uGloss0, uGloss1, uGloss2, uGloss3;
uniform float uTile0, uTile1, uTile2, uTile3;
uniform vec2 uModel0, uModel1, uModel2, uModel3;
uniform float uBlendTile, uDecalGloss;
#ifdef SC_HAL
uniform sampler2D uHal;
uniform highp sampler3D uHueLut;
// The LUT holds two 8^3 colour cubes stacked in depth: positive shifts in
// the first half, negative in the second; |shift| blends towards it.
vec3 hueShift( vec3 c, float shift ) {
	vec3 uvw = c * 0.875 + 0.0625;
	uvw.z = 0.5 * ( uvw.z + step( shift, -1e-6 ) );
	return mix( c, texture( uHueLut, uvw ).rgb, abs( shift ) );
}
#endif
varying vec2 vDecalUv;
vec3 layerF0;
float layerGloss;
vec2 layerNormal;
vec2 layerModel;
float decalA;
vec3 blendLayer( vec3 c, float w, vec4 diff, vec4 ng, vec3 color, vec3 f0, float gloss, vec2 model ) {
	layerGloss = mix( layerGloss, ng.b * gloss, w );
	layerModel = mix( layerModel, model, w );
	layerF0 = mix( layerF0, f0, w );
	layerNormal = mix( layerNormal, ng.rg, w );
	return mix( c, diff.rgb * color, w );
}`
			)
			.replace(
				'#include <map_fragment>',
				`vec2 uv0 = vMapUv * uTile0;
vec4 ng0 = texture2D( normalMap, uv0 );
vec3 layerColor = texture2D( map, uv0 ).rgb * uColor0;
layerGloss = ng0.b * uGloss0;
layerF0 = uF00;
layerNormal = ng0.rg;
layerModel = uModel0;
vec3 bw = texture2D( uBlend, vMapUv * uBlendTile ).rgb * uBlendWeights;
vec2 uv1 = vMapUv * uTile1;
vec2 uv2 = vMapUv * uTile2;
vec2 uv3 = vMapUv * uTile3;
// Nested from the base up, so R outranks G outranks B: weights R,
// G(1-R), B(1-R)(1-G) and (1-R)(1-G)(1-B) for the base.
layerColor = blendLayer( layerColor, bw.b, texture2D( uL3Diff, uv3 ), texture2D( uL3NG, uv3 ), uColor3, uF03, uGloss3, uModel3 );
layerColor = blendLayer( layerColor, bw.g, texture2D( uL2Diff, uv2 ), texture2D( uL2NG, uv2 ), uColor2, uF02, uGloss2, uModel2 );
layerColor = blendLayer( layerColor, bw.r, texture2D( uL1Diff, uv1 ), texture2D( uL1NG, uv1 ), uColor1, uF01, uGloss1, uModel1 );
#ifdef SC_HAL
vec3 hal = texture2D( uHal, vMapUv ).rgb;
float halLum = hal.z * 0.4 + 0.8;
float halShift = clamp( ( hal.x - 0.5 ) * 2.0, -1.0, 1.0 );
layerColor = hueShift( clamp( layerColor * halLum, 0.0, 1.0 ), halShift ) * hal.y;
layerF0 = hueShift( clamp( layerF0 * halLum, 0.0, 1.0 ), halShift ) * hal.y;
#endif
#ifdef SC_MACRO
macroNG = texture2D( uMacroNrm, vMapUv ).rgb;
#endif
#ifdef SC_MACRO_GLOSS
layerGloss *= macroNG.b;
#endif
diffuseColor.rgb *= layerColor;
decalA = 0.0;
#ifdef SC_DECAL
float inDiffuse = step( 2.0, vDecalUv.x ) * ( 1.0 - step( 3.0, vDecalUv.x ) );
float inStencil = step( 2.0, vDecalUv.y ) * ( 1.0 - step( 3.0, vDecalUv.y ) );
vec4 decalTex = texture2D( uDecal, vec2( vDecalUv.x - 2.0, vDecalUv.y ) );
decalA = decalTex.a * inDiffuse * ( 1.0 - inStencil );
diffuseColor.rgb = mix( diffuseColor.rgb, decalTex.rgb, decalA );
#endif`
			)
			.replace(
				'#include <roughnessmap_fragment>',
				`float roughnessFactor = mix( 1.0 - layerGloss, 1.0 - uDecalGloss, decalA );`
			)
			.replace(IBL_LINE, SPECULAR_ONLY_IBL);
		shader.fragmentShader = patchChunk(
			shader.fragmentShader,
			'normal_fragment_maps',
			MAP_N_LINE,
			`vec2 nxy = layerNormal * 2.0 - 1.0;
vec3 nLayer = vec3( nxy, sqrt( max( 1.0 - dot( nxy, nxy ), 0.0 ) ) );
#ifdef SC_MACRO
vec2 mxy = macroNG.rg * 2.0 - 1.0;
vec3 nMacro = vec3( mxy, sqrt( max( 1.0 - dot( mxy, mxy ), 0.0 ) ) );
vec3 mapN = normalize( vec3( nMacro.xy + nLayer.xy, nMacro.z * nLayer.z ) );
#else
vec3 mapN = nLayer;
#endif`
		);
		shader.fragmentShader = withF0(
			shader.fragmentShader,
			'mix( layerF0, uDecalSpec, decalA ) * ( 1.0 - layerModel.x * ( 1.0 - decalA ) )',
			// Cloth trades the specular lobe for a soft sheen of its own colour.
			`#ifdef USE_SHEEN
material.sheenColor = layerModel.x * ( 1.0 - decalA ) * sqrt( layerColor ) * 0.5;
#endif
#ifdef USE_CLEARCOAT
material.clearcoat = layerModel.y * ( 1.0 - decalA );
#endif`
		);
	};
	return m;
}
