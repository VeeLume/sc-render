// Finds animations and items by plain words, for `render.mjs find`: the names
// are the game's own (`emote_cry_m_stand_covermouth_generic_02`).

/** Takes part in telling variants of one thing apart, not things. */
const VARIANT = /^(\d.*|[mf]|nw|generic)$/;
/** A way into or out of something, seldom what one looks for. */
const BETWEEN = /^(enter|exit|to[a-z]*|intro|outro|select|deselect|drop|transitions?|turn(left|right).*|from[a-z]*)$/;

const tokens = (name: string): string[] => name.toLowerCase().match(/[a-z]+|\d+[a-z]?/g) ?? [];

/** How well `words` fit: 0 when each is a word of `name`, more the further they are from it; `null` when one is missing. */
function fit(words: string[], name: string, around: string): number | null {
	const own = tokens(name);
	const all = tokens(around);
	let sum = 0;
	for (const w of words) {
		if (own.includes(w)) continue;
		if (own.some((t) => t.startsWith(w))) sum += 1;
		else if (all.includes(w)) sum += 2;
		// Within a word only when it is long: "sit" is in every "transition".
		else if (w.length > 3 && name.toLowerCase().includes(w)) sum += 3;
		else return null;
	}
	return sum;
}

/** Whether a name has all the words, or something that starts with or has them. */
export const fits = (words: string[], name: string) => fit(words.flatMap(tokens), name, name) !== null || words.every((w) => name.toLowerCase().includes(w));

/** What a clip's name says without the numbers of its variants. */
export const kindOf = (path: string) => variantless(tokens(clipName(path)));
const variantless = (own: string[]) => own.filter((t) => !VARIANT.test(t)).sort().join(' ');

export interface Found<T> {
	what: T;
	/** Others that differ only in their number, colour or the like. */
	alike: number;
}

/**
 * What of `all` has every word, the best first. `name` is what counts, `around`
 * (the folder, the label) comes after it. Variants are one entry, unless `each`.
 */
export function find<T>(all: T[], query: string, name: (x: T) => string, around: (x: T) => string, each = false): Found<T>[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const hits = all.flatMap((what) => {
		const n = name(what);
		const off = fit(words, n, around(what));
		if (off === null) return [];
		const own = tokens(n);
		const between = own.some((t) => BETWEEN.test(t) && !words.includes(t)) || /transition/.test(around(what));
		// What is laid over another clip (`_add`) moves little of its own.
		// Items without a name in the game are mostly tests and props.
		const nameless = /placeholder/i.test(around(what));
		const order = off * 4 + (between || nameless ? 6 : 0) + (own.includes('add') ? 3 : 0) + (own[0] === 'emote' ? 0 : 1);
		return [{ what, n, own, order }];
	});
	hits.sort((a, b) => a.order - b.order || a.n.length - b.n.length || (a.n < b.n ? -1 : 1));
	const kinds = new Map<string, Found<T>>();
	for (const { what, n, own } of hits) {
		const kind = each ? n : variantless(own);
		const known = kinds.get(kind);
		if (known) known.alike++;
		else kinds.set(kind, { what, alike: 0 });
	}
	return [...kinds.values()];
}

/** A clip's file name without its extension, and the folder it is in. */
export function clipName(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1).replace(/\.caf$/, '');
}

/** The clips that move a body: those of faces drive its expressions, and no bones. */
export const movesBody = (path: string) => !/_face\.caf$|\/face\//.test(path);
