// Which face animation goes with a figure and what it does.
import type { ScenePart } from '@veelume/sc-render';

/** The head's geometry file, which a face animation is played on. */
export function headOf(part: ScenePart): string | null {
	for (const { geometry } of part.pieces) if (/_head\.skin$/i.test(geometry)) return geometry;
	for (const a of part.attachments) {
		const head = headOf(a.part);
		if (head) return head;
	}
	return null;
}

/** Where the game keeps the face of a body's animation: `face/<name>_face.caf` beside it. Not every one has it. */
export function faceClipOf(clip: string): string {
	const path = clip.slice(clip.indexOf('#') + 1);
	const name = path.lastIndexOf('/') + 1;
	return `${path.slice(0, name)}face/${path.slice(name, -'.caf'.length)}_face.caf`;
}
