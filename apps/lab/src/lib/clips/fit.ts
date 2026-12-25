// The best quality that is small enough. No format can say beforehand how large
// it will be, so it is tried.

export interface Try {
	fps: number;
	/** 0 (small) to 100 (good). */
	quality: number;
}

/** From good to small. Movement goes before looks: twelve frames a second still read as a dance. */
const RUNGS: Try[] = [
	{ fps: 30, quality: 90 },
	{ fps: 30, quality: 75 },
	{ fps: 30, quality: 60 },
	{ fps: 25, quality: 55 },
	{ fps: 20, quality: 55 },
	{ fps: 20, quality: 45 },
	{ fps: 15, quality: 45 },
	{ fps: 15, quality: 35 },
	{ fps: 12, quality: 35 },
	{ fps: 12, quality: 22 },
	{ fps: 10, quality: 18 },
	{ fps: 10, quality: 5 }
];

/** A video mostly holds what changed, so its frames are cheap and stay longer. */
const VIDEO_RUNGS: Try[] = [
	...[90, 75, 65, 55, 45, 37, 30, 22].map((quality) => ({ fps: 30, quality })),
	{ fps: 24, quality: 18 },
	{ fps: 20, quality: 12 },
	{ fps: 15, quality: 5 },
	{ fps: 12, quality: 0 }
];

export interface Fitted extends Try {
	bytes: Uint8Array<ArrayBuffer>;
	/** Not larger than allowed; `false` when even the smallest is. */
	fits: boolean;
}

/**
 * The first rung that fits, searched by halves: a lower one is never larger,
 * near enough. Without a limit, the second: the first is not worth its size.
 */
export async function fit(
	maxBytes: number | undefined,
	maxFps: number,
	video: boolean,
	encode: (t: Try) => Promise<Uint8Array<ArrayBuffer>>,
	ontry?: (t: Try, tried: number) => void
): Promise<Fitted> {
	const rungs = (video ? VIDEO_RUNGS : RUNGS).map((r) => ({ ...r, fps: Math.min(r.fps, maxFps) }));
	let tried = 0;
	const at = async (i: number) => {
		ontry?.(rungs[i], ++tried);
		return { ...rungs[i], bytes: await encode(rungs[i]) };
	};
	if (maxBytes === undefined) return { ...(await at(1)), fits: true };
	let best: Fitted | null = null;
	let [from, to] = [0, rungs.length - 1];
	while (from <= to) {
		const middle = (from + to) >> 1;
		const now = await at(middle);
		if (now.bytes.length <= maxBytes) {
			best = { ...now, fits: true };
			to = middle - 1;
		} else {
			if (middle === rungs.length - 1) return { ...now, fits: false };
			from = middle + 1;
		}
	}
	return best!;
}
