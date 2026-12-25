import type { MotionChain, MotionStep } from '@veelume/sc-render';
import { storedValue } from '@veelume/ui';

/** One animation of the clip being put together. */
export interface Block extends MotionStep {
	id: number;
	/** Seconds the whole animation lasts; 0 for a held pose. */
	full: number;
}

/** Seconds a new block takes to go over into the next. */
const BLEND = 0.3;
/** Seconds a pose is held at first. */
const HELD = 2;
export const SHORTEST = 0.2;

const isBlock = (b: Partial<Block> | null) =>
	typeof b?.clip === 'string' && [b.id, b.full, b.start, b.length, b.blend].every((n) => typeof n === 'number');

/** What the last clip was made of, kept for the next start. */
const kept = storedValue<Block[]>('clips.blocks', [], (v): v is Block[] => Array.isArray(v) && v.every(isBlock));

/** The clip being put together, whichever page is up. */
class Strip {
	blocks = $state<Block[]>($state.snapshot(kept.value));
	/** The last goes over into the first. */
	looped = $state(true);
	selected = $state<number | null>(null);
	private ids = Math.max(0, ...this.blocks.map((b) => b.id));

	readonly current = $derived(this.blocks.find((b) => b.id === this.selected) ?? null);

	get chain(): MotionChain {
		const steps = this.blocks.map(({ clip, over, start, length, blend }) => ({ clip, over, start, length, blend }));
		return { steps, looped: this.looped };
	}

	/** After the selected block, else at the end. */
	add(clip: string, full: number) {
		const block = { id: ++this.ids, clip, over: null, start: 0, length: full || HELD, blend: BLEND, full };
		const at = this.blocks.findIndex((b) => b.id === this.selected);
		this.blocks.splice(at < 0 ? this.blocks.length : at + 1, 0, block);
		this.selected = block.id;
	}

	remove(id: number) {
		const at = this.blocks.findIndex((b) => b.id === id);
		this.blocks.splice(at, 1);
		if (this.selected === id) this.selected = (this.blocks[at] ?? this.blocks[at - 1])?.id ?? null;
	}

	/** Puts a block where another is, which makes room. */
	move(id: number, to: number) {
		const from = this.blocks.findIndex((b) => b.id === id);
		if (from < 0 || to < 0 || to >= this.blocks.length || from === to) return;
		const [block] = this.blocks.splice(from, 1);
		this.blocks.splice(to, 0, block);
	}
}

export const strip = new Strip();

$effect.root(() => {
	$effect(() => {
		kept.value = $state.snapshot(strip.blocks);
	});
});
