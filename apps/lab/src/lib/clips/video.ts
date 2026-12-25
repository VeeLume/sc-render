// Clips as video, with the encoders the browser brings. A see-through one is
// two videos, the picture and how see-through it is: WebM and AVIF keep them
// side by side.
import { BufferTarget, CanvasSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output, Quality, WebMOutputFormat } from 'mediabunny';
import { planesOf } from './planes';

/** A clip's frames; `frame` may give the same canvas each time. */
export interface Frames {
	/** Width and height in pixels, even. */
	size: number;
	count: number;
	/** How long all of them show together. */
	seconds: number;
	frame(i: number): HTMLCanvasElement;
}

interface Chunk {
	data: Uint8Array<ArrayBuffer>;
	key: boolean;
}

const CODECS = {
	vp9: { name: 'vp09.00.31.08', fullRange: false },
	av1: { name: 'av01.0.08M.08', fullRange: true }
};
type Codec = keyof typeof CODECS;

/**
 * Bits a second for `quality` from 0 (small) to 100. The encoders' other way,
 * one quantizer for every frame, stays four times too large at its worst.
 */
const bitrateFor = ({ size, count, seconds }: Frames, quality: number) =>
	Math.round(size * size * (count / seconds) * 0.02 * 2 ** (quality / 22));

/** Frames the encoders may be behind before the next is drawn. */
const WAITING = 8;

const colorSpace = (fullRange: boolean): VideoColorSpaceInit => ({ primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'smpte170m', fullRange });

class Encoder {
	readonly chunks: Chunk[] = [];
	private failed: Error | null = null;
	private readonly encoder: VideoEncoder;

	constructor(
		codec: Codec,
		private readonly frames: Frames,
		bitrate: number,
		private readonly fullRange: boolean
	) {
		const { size, count, seconds } = frames;
		this.encoder = new VideoEncoder({
			output: (chunk) => {
				const data = new Uint8Array(chunk.byteLength);
				chunk.copyTo(data);
				this.chunks.push({ data, key: chunk.type === 'key' });
			},
			error: (e) => (this.failed = e)
		});
		this.encoder.configure({
			codec: CODECS[codec].name,
			width: size,
			height: size,
			framerate: count / seconds,
			bitrate,
			bitrateMode: 'variable',
			latencyMode: 'quality',
			// The same file on every computer.
			hardwareAcceleration: 'prefer-software'
		});
	}

	async add(planes: Uint8Array<ArrayBuffer>, i: number) {
		const { size, count, seconds } = this.frames;
		const picture = new VideoFrame(planes, {
			format: 'I420',
			codedWidth: size,
			codedHeight: size,
			timestamp: Math.round((i / count) * seconds * 1e6),
			duration: Math.round((seconds / count) * 1e6),
			colorSpace: colorSpace(this.fullRange)
		});
		// One whole picture is enough: a clip is played from its start.
		this.encoder.encode(picture, { keyFrame: i === 0 });
		picture.close();
		while (this.encoder.encodeQueueSize > WAITING && !this.failed) await new Promise((r) => this.encoder.addEventListener('dequeue', r, { once: true }));
		if (this.failed) throw this.failed;
	}

	async finish(): Promise<Chunk[]> {
		await this.encoder.flush();
		this.encoder.close();
		if (this.failed) throw this.failed;
		return this.chunks;
	}
}

/** The clip as two videos of `codec`; `quality` from 0 (small) to 100. */
export async function twoVideos(codec: Codec, frames: Frames, quality: number): Promise<{ colour: Chunk[]; cover: Chunk[] }> {
	const { fullRange } = CODECS[codec];
	const bitrate = bitrateFor(frames, quality);
	const colour = new Encoder(codec, frames, bitrate, fullRange);
	// Flat but for its edge, which has to be clean.
	const cover = new Encoder(codec, frames, Math.round(bitrate * 0.4), true);
	for (let i = 0; i < frames.count; i++) {
		const planes = planesOf(frames.frame(i), fullRange);
		await Promise.all([colour.add(planes.colour, i), cover.add(planes.cover, i)]);
	}
	const [a, b] = await Promise.all([colour.finish(), cover.finish()]);
	return { colour: a, cover: b };
}

export async function webm(frames: Frames, quality: number): Promise<Uint8Array<ArrayBuffer>> {
	const { size, count, seconds } = frames;
	const { colour, cover } = await twoVideos('vp9', frames, quality);
	const target = new BufferTarget();
	const output = new Output({ format: new WebMOutputFormat(), target });
	const source = new EncodedVideoPacketSource('vp9');
	output.addVideoTrack(source);
	await output.start();
	const decoderConfig = { codec: CODECS.vp9.name, codedWidth: size, codedHeight: size, colorSpace: colorSpace(CODECS.vp9.fullRange) };
	for (const [i, { data, key }] of colour.entries()) {
		const packet = new EncodedPacket(data, key ? 'key' : 'delta', (i / count) * seconds, seconds / count, undefined, undefined, { alpha: cover[i].data });
		await source.add(packet, i ? undefined : { decoderConfig });
	}
	await output.finalize();
	return new Uint8Array(target.buffer!);
}

/** H.264, which plays everywhere and is never see-through. */
export async function mp4(frames: Frames, quality: number): Promise<Uint8Array<ArrayBuffer>> {
	const { count, seconds, frame } = frames;
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
	const source = new CanvasSource(frame(0), {
		codec: 'avc',
		quality: new Quality({ bitrate: bitrateFor(frames, quality) }),
		alpha: 'discard',
		keyFrameInterval: seconds + 1
	});
	output.addVideoTrack(source);
	await output.start();
	for (let i = 0; i < count; i++) {
		if (i) frame(i);
		await source.add((i / count) * seconds, seconds / count);
	}
	await output.finalize();
	return new Uint8Array(target.buffer!);
}
