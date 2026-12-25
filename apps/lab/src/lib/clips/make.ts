// A clip out of what a cell plays: its frames drawn one by one, encoded until
// they fit.
import type { Cell } from '@veelume/sc-render';
import { fit, type Fitted, type Try } from './fit';
import { FORMATS, type ClipFormat } from './targets';
import { mp4, twoVideos, webm, type Frames } from './video';

export interface ClipLook {
	/** A colour behind the figure; `null` for nothing. A stage covers either. */
	background: string | null;
	/** The white edge of a sticker. */
	outline: boolean;
}

export interface ClipOrder extends ClipLook {
	format: ClipFormat;
	/** Width and height in pixels. */
	size: number;
	maxBytes?: number;
	maxFps: number;
}

/** The formats a page cannot write: `lab-clips`, over whatever the page talks to it with. */
export interface ClipEncoder {
	/** Keep these PNG files (base64), which show for `seconds` together, for `encode`. */
	frames(png: string[], seconds: number): Promise<void>;
	/** The file, in base64. */
	encode(format: ClipFormat, quality: number): Promise<string>;
	/** AV1 pictures as an AVIF file, all in base64. */
	avif(video: AvifVideo): Promise<string>;
}

export interface AvifVideo {
	/** Width and height in pixels. */
	size: number;
	seconds: number;
	/** The pictures, then how see-through each is. */
	colour: string[];
	cover: string[];
}

export interface Clip extends Fitted {
	format: ClipFormat;
	size: number;
	seconds: number;
	frames: number;
}

/** What `makeClip` ends with once it was asked to stop. */
export const STOPPED = new Error('stopped');

/** Bytes of memory the frames may take while a picture format is written. */
const ROOM = 2e9;

/** What MP4 stands on when nothing is asked for behind the figure. */
const BEHIND_VIDEO = '#ffffff';

/** Draws moments of a cell's motion as the clip has them. */
export class Painter {
	private readonly out: HTMLCanvasElement;
	private readonly cut: HTMLCanvasElement;

	constructor(
		private readonly cell: Cell,
		private readonly size: number,
		private readonly look: ClipLook
	) {
		const canvas = () => Object.assign(document.createElement('canvas'), { width: size, height: size });
		this.out = canvas();
		this.cut = canvas();
		// Drawn at twice the size, for smooth edges.
		cell.resize(size, size, 2);
	}

	/** The picture at a moment; the next call draws over it. */
	at(seconds: number): HTMLCanvasElement {
		const { size, look } = this;
		this.cell.hold(seconds);
		const g = this.out.getContext('2d', { willReadFrequently: true })!;
		g.globalCompositeOperation = 'copy';
		g.fillStyle = look.background ?? 'transparent';
		g.fillRect(0, 0, size, size);
		g.globalCompositeOperation = 'source-over';
		g.imageSmoothingQuality = 'high';
		if (look.outline) this.edge(g);
		g.drawImage(this.cell.canvas, 0, 0, size, size);
		return this.out;
	}

	/** The figure's shape in white, a little wider all round. */
	private edge(g: CanvasRenderingContext2D) {
		const { size, cut } = this;
		const c = cut.getContext('2d')!;
		c.imageSmoothingQuality = 'high';
		c.globalCompositeOperation = 'copy';
		c.drawImage(this.cell.canvas, 0, 0, size, size);
		c.globalCompositeOperation = 'source-in';
		c.fillStyle = '#fff';
		c.fillRect(0, 0, size, size);
		const width = outlineWidth(size);
		for (let i = 0; i < 24; i++) {
			const turn = (i / 24) * 2 * Math.PI;
			g.drawImage(cut, width * Math.cos(turn), width * Math.sin(turn));
		}
	}
}

/** Pixels the white edge is wide on a picture of `size`. */
export const outlineWidth = (size: number) => size * 0.012;

const pngOf = (canvas: HTMLCanvasElement) => canvas.toDataURL('image/png').split(',')[1];

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export function toBase64(bytes: Uint8Array): string {
	let text = '';
	for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(text);
}

/**
 * The motion `cell` plays, once round, as a file. The cell is left held and
 * at the clip's size: resize it and let it play again afterwards.
 */
export async function makeClip(
	cell: Cell,
	order: ClipOrder,
	encoder: ClipEncoder,
	{ ontry, stopped }: { ontry?: (t: Try, tried: number) => void; stopped?: () => boolean } = {}
): Promise<Clip> {
	const seconds = cell.duration;
	if (!seconds) throw new Error('Nothing moves yet: add an animation first.');
	const { format, size } = order;
	const background = order.background ?? (FORMATS[format].seeThrough ? null : BEHIND_VIDEO);
	const painter = new Painter(cell, size, { ...order, background });
	const countAt = (fps: number) => Math.max(2, Math.round(seconds * fps));
	/** The frames the encoder has now. */
	let sent = 0;
	const encode = async ({ fps, quality }: Try) => {
		const count = countAt(fps);
		const frame = (i: number) => {
			if (stopped?.()) throw STOPPED;
			return painter.at((i / count) * seconds);
		};
		const frames: Frames = { size, count, seconds, frame };
		if (format === 'webm') return webm(frames, quality);
		if (format === 'mp4') return mp4(frames, quality);
		if (format === 'avif') {
			const { colour, cover } = await twoVideos('av1', frames, quality);
			return fromBase64(await encoder.avif({ size, seconds, colour: colour.map((c) => toBase64(c.data)), cover: cover.map((c) => toBase64(c.data)) }));
		}
		if (sent !== count) {
			if (count * size * size * 4 > ROOM) throw new Error('This is too long for so large a picture: choose a smaller one, a shorter clip, or a video format.');
			const png: string[] = [];
			for (let i = 0; i < count; i++) {
				png.push(pngOf(frame(i)));
				// Let the window answer now and then.
				if (i % 16 === 15) await new Promise((r) => setTimeout(r));
			}
			await encoder.frames(png, seconds);
			sent = count;
		}
		if (stopped?.()) throw STOPPED;
		return fromBase64(await encoder.encode(format, quality));
	};
	const fitted = await fit(order.maxBytes, order.maxFps, FORMATS[format].video, encode, ontry);
	return { ...fitted, format, size, seconds, frames: countAt(fitted.fps) };
}
