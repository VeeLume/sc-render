// Reading a submaterial: its named values, its texture slots, its colours.
import * as THREE from 'three';
import type { Library } from '../library';
import type { PartLook, ScenePaletteDecal, ScenePaletteEntry, SubMaterialInfo } from '../types';

/** A tint palette: entries A, B, C and the logo. */
export interface Palette {
	entries: ScenePaletteEntry[];
	decal: ScenePaletteDecal | null;
}

/**
 * A submaterial's named values, a saved character's in place of its own. The
 * engine does not mind how a name is spelled: files differ in upper and lower case.
 */
export function valuesOf(s: SubMaterialInfo | undefined, look?: PartLook) {
	const named = new Map<string, string>();
	// Of a value named twice the first counts.
	for (const [k, v] of s?.params ?? []) if (!named.has(k.toLowerCase())) named.set(k.toLowerCase(), v);
	const own = (k: string) => named.get(k.toLowerCase());
	return {
		has: (feature: string) => !!s?.features.includes(feature),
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
		/** A slot's file; `$RenderToTexture` and `$TintPaletteDecal` are none. */
		file(name: string): string | undefined {
			const file = look?.textures.find(([key]) => key === name)?.[1] ?? (s && slot(s, name)?.file);
			return file?.startsWith('$') ? undefined : file;
		}
	};
}

export const grey = (v: number) => new THREE.Color(v, v, v);

export function slot(s: SubMaterialInfo, name: string) {
	return s.textures.find((t) => t.slot === name);
}

export const isNormal = (file: string) => /_ddna?\./i.test(file) || /_ddna?$/i.test(file);

export const hasGloss = (file: string) => /_ddna\./i.test(file);

export function color(c: [number, number, number]): THREE.Color {
	return new THREE.Color().setRGB(c[0], c[1], c[2]);
}

export function srgb(c: [number, number, number]): THREE.Color {
	return new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
}

/** Texture samplers a material may still use, counted down as they are taken. */
export interface Room {
	left: number;
}

/** Load an optional texture if a sampler is left for it. */
export async function ifRoom(lib: Library, room: Room, file: string | undefined): Promise<THREE.Texture | null> {
	if (!file || file.startsWith('$') || room.left < 1) return null;
	const tex = await lib.texture(file, 'color');
	if (tex) room.left--;
	return tex;
}

export const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

/** A flat `normal_gloss` texel: normal (0, 0), gloss 1. */
export const FLAT_GLOSS = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
FLAT_GLOSS.needsUpdate = true;
