<script lang="ts">
	/**
	 * The clip's animations as blocks in the order they play, as wide as they
	 * are long. A click picks one to change below; dragging or the arrow keys
	 * move it.
	 */
	import { Button } from '@veelume/ui';
	import { SHORTEST, strip, type Block } from '$lib/clips/strip.svelte';
	import { clipName } from '$lib/figure.svelte';
	import Check from './Check.svelte';
	import Slider from './Slider.svelte';

	let {
		seconds,
		time,
		disabled = false
	}: {
		/** How long the whole clip is. */
		seconds: number;
		/** The moment it is at. */
		time: number;
		disabled?: boolean;
	} = $props();

	const current = $derived(strip.current);
	const at = $derived(strip.blocks.findIndex((b) => b.id === strip.selected));
	/** A held pose has no end; of an animation, what is left after its start, and round again. */
	const longest = $derived(current ? Math.max(4, current.full * 2) : 4);

	let row = $state<HTMLOListElement>();
	let dragged: { id: number; x: number; moving: boolean } | null = null;

	function drag(e: PointerEvent) {
		if (!dragged || !row) return;
		if (!dragged.moving && Math.abs(e.clientX - dragged.x) < 6) return;
		dragged.moving = true;
		const middles = [...row.children].map((c) => c.getBoundingClientRect()).map((r) => r.left + r.width / 2);
		const from = strip.blocks.findIndex((b) => b.id === dragged!.id);
		// Past the middle of a neighbour, it takes its place.
		if (from > 0 && e.clientX < middles[from - 1]) strip.move(dragged.id, from - 1);
		else if (from < middles.length - 1 && e.clientX > middles[from + 1]) strip.move(dragged.id, from + 1);
	}

	function key(e: KeyboardEvent, b: Block, i: number) {
		if (e.key === 'Delete') strip.remove(b.id);
		else if (e.key === 'ArrowLeft') strip.move(b.id, i - 1);
		else if (e.key === 'ArrowRight') strip.move(b.id, i + 1);
		else return;
		e.preventDefault();
	}
</script>

<section class="grid shrink-0 gap-3 rounded-lg border bg-card p-3 text-sm" inert={disabled}>
	<div class="flex items-center gap-4">
		<h2 class="font-semibold">Clip</h2>
		<span class="text-muted-foreground tabular-nums">{seconds.toFixed(1)} s</span>
		<div class="ml-auto"><Check bind:checked={strip.looped}>Loop smoothly</Check></div>
	</div>

	{#if strip.blocks.length}
		<div class="relative overflow-x-auto pb-1">
			<ol bind:this={row} class="flex min-w-full gap-1">
				{#each strip.blocks as b, i (b.id)}
					<li class="min-w-24" style="flex: {b.length} 1 0">
						<button
							type="button"
							class="block w-full cursor-grab touch-none rounded-md border px-2 py-2 text-left select-none
							       {b.id === strip.selected ? 'border-primary bg-primary/15' : 'bg-background hover:bg-accent'}"
							aria-pressed={b.id === strip.selected}
							title={clipName(b.clip)}
							onclick={() => (strip.selected = b.id)}
							onkeydown={(e) => key(e, b, i)}
							onpointerdown={(e) => {
								e.currentTarget.setPointerCapture(e.pointerId);
								dragged = { id: b.id, x: e.clientX, moving: false };
							}}
							onpointermove={drag}
							onpointerup={() => (dragged = null)}
							onpointercancel={() => (dragged = null)}
						>
							<span class="block truncate">{clipName(b.clip)}</span>
							<span class="block truncate text-xs text-muted-foreground tabular-nums">
								{b.length.toFixed(1)} s{#if b.over}, with {clipName(b.over)}{/if}
							</span>
						</button>
					</li>
				{/each}
			</ol>
			<div class="absolute bottom-0 left-0 h-0.5 bg-primary" style="width: {seconds ? (time / seconds) * 100 : 0}%"></div>
		</div>
	{:else}
		<p class="rounded-md border border-dashed p-4 text-center text-muted-foreground">Add an animation from the list to start.</p>
	{/if}

	{#if current}
		<div class="grid grid-cols-3 gap-4">
			<Slider
				label="Start, in seconds"
				bind:value={current.start}
				min={0}
				max={Math.max(0.1, current.full - 0.1)}
				step={0.05}
				disabled={!current.full}
			/>
			<Slider label="Length, in seconds" bind:value={current.length} min={SHORTEST} max={longest} step={0.05} />
			<Slider
				label="Blend, in seconds"
				bind:value={current.blend}
				min={0}
				max={1.5}
				step={0.05}
				disabled={!strip.looped && at === strip.blocks.length - 1}
			/>
		</div>
		<div class="flex flex-wrap gap-2">
			<Button variant="outline" disabled={at === 0} onclick={() => strip.move(current.id, at - 1)}>Move left</Button>
			<Button variant="outline" disabled={at === strip.blocks.length - 1} onclick={() => strip.move(current.id, at + 1)}>Move right</Button>
			{#if current.over}<Button variant="outline" onclick={() => (current.over = null)}>Nothing on top</Button>{/if}
			<Button variant="outline" onclick={() => strip.remove(current.id)}>Remove</Button>
		</div>
	{/if}
</section>
