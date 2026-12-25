// The heavy answers of a `RenderSource` out of the bytes the crate lays them
// out in (`sc_render::wire`), however they get here.
import type { RenderSource } from './library';

/** Fetches a route of `sc_render::wire`. */
export type Bytes = (route: string, params: Record<string, string | number>) => Promise<ArrayBuffer>;

/** The first `n` numbers; the data follows them. */
function numbers(bytes: ArrayBuffer, n: number): number[] {
	const view = new DataView(bytes);
	return Array.from({ length: n }, (_, i) => view.getUint32(i * 4, true));
}

/** The part of a source that comes as bytes. */
export function byteSource(bytes: Bytes): Required<Pick<RenderSource, 'motion' | 'chain' | 'texture' | 'hueLut' | 'surroundings'>> {
	const motion = (b: ArrayBuffer) => {
		const [fps, frames, bones] = numbers(b, 3);
		return { fps, frames, bones, data: new Float32Array(b, 12) };
	};
	return {
		motion: async (skeleton, clip, over) => motion(await bytes('motion', { path: clip, skeleton, ...(over ? { over } : {}) })),
		chain: async (skeleton, steps, looped) =>
			motion(await bytes('motion_chain', { skeleton, steps: JSON.stringify(steps), looped: String(looped) })),
		async texture(path, kind, max) {
			const b = await bytes('texture', { path, kind, max });
			const [width, height, srgb, count, skipped] = numbers(b, 5);
			const levels: Uint8Array[] = [];
			let offset = 20;
			for (let i = 0; i < count; i++) {
				const len = Math.max(1, width >> i) * Math.max(1, height >> i) * 4;
				levels.push(new Uint8Array(b, offset, len));
				offset += len;
			}
			return { width, height, srgb: srgb !== 0, skipped, levels };
		},
		async hueLut() {
			const b = await bytes('hue_lut', {});
			const [width, height, depth] = numbers(b, 3);
			return { width, height, depth, data: new Uint8Array(b, 12) };
		},
		async surroundings(ref) {
			const b = await bytes('surroundings', { path: ref.container, file: ref.file });
			const [width, height] = numbers(b, 2);
			return { width, height, data: new Uint16Array(b, 8) };
		}
	};
}
