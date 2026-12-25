// Pictures as video encoders take them: brightness, and two colours at half
// the size.

export interface Planes {
	colour: Uint8Array<ArrayBuffer>;
	/** How see-through it is, as brightness. */
	cover: Uint8Array<ArrayBuffer>;
}

/** Pixels across a block that `fill` gives one colour. */
const BLOCK = 16;

/**
 * Carries the figure's colours on where nothing is, block by block. Colour and
 * cover are packed apart: the black a canvas leaves there would shine through
 * at the figure's edge, and cost bytes for an outline nobody sees.
 */
function fill(pixels: Uint8ClampedArray, size: number) {
	let last = [128, 128, 128];
	for (let top = 0; top < size; top += BLOCK) {
		for (let left = 0; left < size; left += BLOCK) {
			const [bottom, right] = [Math.min(size, top + BLOCK), Math.min(size, left + BLOCK)];
			let [r, g, b, weight, empty] = [0, 0, 0, 0, false];
			for (let y = top; y < bottom; y++) {
				for (let i = (y * size + left) * 4, end = (y * size + right) * 4; i < end; i += 4) {
					const a = pixels[i + 3];
					if (a < 255) empty = true;
					r += pixels[i] * a;
					g += pixels[i + 1] * a;
					b += pixels[i + 2] * a;
					weight += a;
				}
			}
			if (weight) last = [r / weight, g / weight, b / weight];
			if (!empty) continue;
			for (let y = top; y < bottom; y++) {
				for (let i = (y * size + left) * 4, end = (y * size + right) * 4; i < end; i += 4) {
					if (!pixels[i + 3]) [pixels[i], pixels[i + 1], pixels[i + 2]] = last;
				}
			}
		}
	}
}

/**
 * After BT.601, over all of 0 to 255 or, as video usually has it, the part
 * from 16 to 235. `size` is even.
 */
export function planesOf(canvas: HTMLCanvasElement, fullRange: boolean): Planes {
	const size = canvas.width;
	const { data } = canvas.getContext('2d')!.getImageData(0, 0, size, size);
	const cells = size * size;
	const cover = new Uint8Array(cells * 1.5).fill(128, cells);
	for (let i = 0; i < cells; i++) cover[i] = data[i * 4 + 3];
	fill(data, size);
	const colour = new Uint8Array(cells * 1.5);
	const [dark, light, tint] = fullRange ? [0, 1, 1] : [16, 219 / 255, 224 / 255];
	for (let i = 0, p = 0; i < cells; i++, p += 4) {
		colour[i] = dark + light * (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) + 0.5;
	}
	const half = size / 2;
	for (let y = 0, at = cells; y < half; y++) {
		for (let x = 0; x < half; x++, at++) {
			const p = (y * size + x) * 8;
			const q = p + size * 4;
			const mean = (c: number) => (data[p + c] + data[p + 4 + c] + data[q + c] + data[q + 4 + c]) / 4;
			const [r, g, b] = [mean(0), mean(1), mean(2)];
			const grey = 0.299 * r + 0.587 * g + 0.114 * b;
			colour[at] = Math.min(255, 128.5 + (tint * (b - grey)) / 1.772);
			colour[at + half * half] = Math.min(255, 128.5 + (tint * (r - grey)) / 1.402);
		}
	}
	return { colour, cover };
}
