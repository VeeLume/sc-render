// Where a clip is for: the format an app takes and what it allows.

export type ClipFormat = 'webp' | 'gif' | 'apng' | 'avif' | 'jxl' | 'webm' | 'mp4';

export interface FormatInfo {
	label: string;
	extension: string;
	type: string;
	/** Can have nothing behind the figure. */
	seeThrough: boolean;
	/** The lab can show the finished file. */
	shows: boolean;
	/** Packed as one, however it is shown. */
	video: boolean;
	note: string;
}

export const FORMATS: Record<ClipFormat, FormatInfo> = {
	webp: { label: 'WebP', extension: 'webp', type: 'image/webp', seeThrough: true, shows: true, video: false, note: 'Small, soft edges, plays almost everywhere.' },
	gif: { label: 'GIF', extension: 'gif', type: 'image/gif', seeThrough: true, shows: true, video: false, note: 'Plays everywhere, but is large and has hard edges.' },
	apng: { label: 'APNG', extension: 'png', type: 'image/png', seeThrough: true, shows: true, video: false, note: 'Clean edges, large.' },
	avif: { label: 'AVIF', extension: 'avif', type: 'image/avif', seeThrough: true, shows: true, video: true, note: 'Very small. Browsers show it, few chat apps do.' },
	jxl: { label: 'JPEG XL', extension: 'jxl', type: 'image/jxl', seeThrough: true, shows: false, video: false, note: 'New. Few apps show it yet, and neither does the lab.' },
	webm: { label: 'WebM', extension: 'webm', type: 'video/webm', seeThrough: true, shows: true, video: true, note: 'A small video that can be see-through.' },
	mp4: { label: 'MP4', extension: 'mp4', type: 'video/mp4', seeThrough: false, shows: true, video: true, note: 'A small video, never see-through.' }
};

export interface Target {
	id: string;
	label: string;
	/** The first is the usual one. */
	formats: ClipFormat[];
	/** Width and height in pixels; the first is the usual one. */
	sizes: number[];
	maxBytes?: number;
	maxSeconds?: number;
	maxFps: number;
	note?: string;
}

export const TARGETS: Target[] = [
	{ id: 'whatsapp', label: 'WhatsApp sticker', formats: ['webp'], sizes: [512], maxBytes: 500_000, maxSeconds: 10, maxFps: 30 },
	{ id: 'telegram', label: 'Telegram sticker', formats: ['webm'], sizes: [512], maxBytes: 256_000, maxSeconds: 3, maxFps: 30 },
	{
		id: 'discord',
		label: 'Discord file',
		formats: ['webp', 'gif', 'avif', 'mp4', 'webm'],
		sizes: [512, 320, 720],
		maxBytes: 10_000_000,
		maxFps: 30,
		note: 'Upload it to a chat as it is.'
	},
	{
		id: 'discord-sticker',
		label: 'Discord sticker',
		formats: ['apng'],
		sizes: [320],
		maxBytes: 512_000,
		maxSeconds: 5,
		maxFps: 30,
		note: 'Only for servers with boosts.'
	},
	{ id: 'signal', label: 'Signal sticker', formats: ['apng'], sizes: [512], maxBytes: 300_000, maxSeconds: 3, maxFps: 30 },
	{
		id: 'any',
		label: 'Anywhere',
		formats: ['webp', 'gif', 'apng', 'avif', 'jxl', 'webm', 'mp4'],
		sizes: [512, 320, 720, 1080],
		maxFps: 30
	}
];

export function bytesText(bytes: number): string {
	return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
