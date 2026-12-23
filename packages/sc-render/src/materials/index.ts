// SC submaterials as three.js materials, a file per shader family. Each is a
// MeshStandardMaterial whose texture sampling is patched in onBeforeCompile,
// so lighting and shadows stay three's own. The head of a family's file says
// which of the game's rules it follows and what it leaves out.
//
// Reconstructed behaviour, tuned against in-game screenshots (StarBreaker's
// Blender addon is the reference for slot roles).
import * as THREE from 'three';
import type { Library } from '../library';
import type { PartLook, SubMaterialInfo } from '../types';
import { eye } from './eye';
import { glass } from './glass';
import { hair, hairCap, softEdges } from './hair';
import { hardSurface } from './hard-surface';
import { illum } from './illum';
import { layerBlend } from './layer-blend';
import { meshDecal } from './mesh-decal';
import { organic } from './organic';
import { readSurroundings } from './patch';
import { skin } from './skin';
import type { Palette } from './values';

export { hairCasters, softEdges } from './hair';
export { lightBySurroundings } from './patch';

const NO_DRAW = new Set(['NoDraw']);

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
