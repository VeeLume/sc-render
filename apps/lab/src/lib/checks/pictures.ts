// Pictures compared and laid out side by side, all as base64 PNG.

async function image(png: string): Promise<ImageBitmap> {
	const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
	return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}

async function pixels(png: string): Promise<ImageData> {
	const img = await image(png);
	const g = new OffscreenCanvas(img.width, img.height).getContext('2d', { willReadFrequently: true })!;
	g.drawImage(img, 0, 0);
	return g.getImageData(0, 0, img.width, img.height);
}

function canvas(width: number, height: number) {
	const c = document.createElement('canvas');
	[c.width, c.height] = [width, height];
	return { c, g: c.getContext('2d')! };
}

/** Sheets one below the other, each under its heading. */
export async function stack(sheets: { heading: string; png: string }[]): Promise<string> {
	const line = 34;
	const drawn = await Promise.all(sheets.map(async ({ heading, png }) => ({ heading, img: await image(png) })));
	const { c, g } = canvas(Math.max(...drawn.map(({ img }) => img.width)), drawn.reduce((h, { img }) => h + img.height + line, 0));
	g.fillStyle = '#1e2228';
	g.fillRect(0, 0, c.width, c.height);
	g.fillStyle = '#ffd27a';
	g.font = 'bold 18px sans-serif';
	let y = 0;
	for (const { heading, img } of drawn) {
		g.fillText(heading, 6, y + 24);
		g.drawImage(img, 0, y + line);
		y += img.height + line;
	}
	return base64(c);
}

export const base64 = (c: HTMLCanvasElement) => c.toDataURL('image/png').split(',')[1];

/** A few pixels on edges differ from one run to the next on the same card. */
const NOISE = 5e-4;

/**
 * How far apart two pictures are. `picture` shows where: grey within
 * `tolerance` of 255, red past it.
 */
export async function diff(before: string, after: string, tolerance: number) {
	const [a, b] = await Promise.all([pixels(before), pixels(after)]);
	if (a.width !== b.width || a.height !== b.height) return { equal: false, sizes: `${a.width} x ${a.height}, now ${b.width} x ${b.height}` };
	const { c, g } = canvas(a.width, a.height);
	const shown = g.createImageData(a.width, a.height);
	let [over, max] = [0, 0];
	for (let i = 0; i < a.data.length; i += 4) {
		// Colour counts as far as it is there: that of a clear pixel is noise.
		const [p, q] = [a.data[i + 3], b.data[i + 3]];
		let d = Math.abs(p - q);
		for (let k = i; k < i + 3; k++) d = Math.max(d, Math.round(Math.abs(a.data[k] * p - b.data[k] * q) / 255));
		if (d > tolerance) over++;
		max = Math.max(max, d);
		const v = Math.min(255, d * 8);
		const rest = d > tolerance ? 0 : v;
		shown.data.set([v, rest, rest, 255], i);
	}
	g.putImageData(shown, 0, 0);
	const share = over / (a.width * a.height);
	return { equal: share < NOISE, same: max === 0, over: +(share * 100).toFixed(3), max, picture: base64(c) };
}

/** Pictures under their labels, `columns` to a row, each `width` wide; a cell without one stays empty. */
export async function sheet(cells: { label: string; png?: string }[], columns: number, width = 360): Promise<string> {
	const line = 20;
	const drawn = await Promise.all(cells.map(async ({ label, png }) => ({ label, img: png ? await image(png) : null })));
	const height = (img: ImageBitmap | null) => (img ? Math.round((img.height * width) / img.width) : 0);
	const rows = Array.from({ length: Math.ceil(cells.length / columns) }, (_, r) => drawn.slice(r * columns, (r + 1) * columns));
	const heights = rows.map((row) => line + Math.max(...row.map(({ img }) => height(img))));
	const { c, g } = canvas(
		Math.min(columns, cells.length) * width,
		heights.reduce((a, b) => a + b, 0)
	);
	g.fillStyle = '#1e2228';
	g.fillRect(0, 0, c.width, c.height);
	g.fillStyle = '#fff';
	g.font = '13px sans-serif';
	let y = 0;
	rows.forEach((row, r) => {
		row.forEach(({ label, img }, i) => {
			g.fillText(label, i * width + 4, y + 14, width - 8);
			if (img) g.drawImage(img, i * width, y + line, width, height(img));
		});
		y += heights[r];
	});
	return base64(c);
}
