<script lang="ts">
	/**
	 * The clip's animations as blocks in the order they play, as wide as they
	 * are long. A click picks one to change below; dragging or the arrow keys
	 * move it.
	 */
	import { Button, Icon, Switch } from '@veelume/ui';
	import { Slider } from '@veelume/ui/lab';
	import { SHORTEST, strip, type Block } from '$lib/clips/strip.svelte';
	import { clipName } from '$lib/figure.svelte';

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

	const id = $props.id();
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

<section
	data-region
	aria-label="Clip"
	class="grid shrink-0 gap-(--gap) rounded-lg border border-border bg-card p-(--pad) text-sm"
	inert={disabled}
>
	<div class="flex flex-wrap items-center gap-(--gap) whitespace-nowrap">
		<h2 class="font-semibold">Clip</h2>
		<span class="text-muted-foreground tabular-nums">{seconds.toFixed(1)} s</span>
		<div class="ml-auto flex items-center gap-(--gap)">
			<label for={id}>Loop smoothly</label>
			<Switch {id} checked={strip.looped} onchange={(v) => (strip.looped = v)} />
		</div>
	</div>

	{#if strip.blocks.length}
		<div class="relative overflow-x-auto pb-1">
			<ol bind:this={row} class="flex min-w-full gap-1">
				{#each strip.blocks as b, i (b.id)}
					{@const on = b.id === strip.selected}
					<li class="min-w-24" style="flex: {b.length} 1 0">
						<button
							type="button"
							class="block w-full cursor-grab touch-none rounded-sm border px-2 py-1.5 text-left select-none focus-visible:ring-2
							       focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset
							       {on ? 'border-primary bg-accent text-accent-foreground' : 'border-border bg-background hover:bg-muted'}"
							aria-pressed={on}
							data-tip={clipName(b.clip)}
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
		<p class="rounded-md border border-dashed border-border p-4 text-center text-muted-foreground">Add an animation from the list to start.</p>
	{/if}

	{#if current}
		<div class="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-(--pad)">
			<Slider
				label="Start, in seconds"
				value={current.start}
				max={Math.max(0.1, current.full - 0.1)}
				step={0.05}
				disabled={!current.full}
				onchange={(v) => (current.start = v)}
			/>
			<Slider
				label="Length, in seconds"
				value={current.length}
				min={SHORTEST}
				max={longest}
				step={0.05}
				onchange={(v) => (current.length = v)}
			/>
			<Slider
				label="Blend, in seconds"
				value={current.blend}
				max={1.5}
				step={0.05}
				disabled={!strip.looped && at === strip.blocks.length - 1}
				onchange={(v) => (current.blend = v)}
			/>
		</div>
		<div class="flex flex-wrap gap-2">
			<Button variant="secondary" disabled={at === 0} onclick={() => strip.move(current.id, at - 1)}><Icon icon="back" /> Move left</Button>
			<Button variant="secondary" disabled={at === strip.blocks.length - 1} onclick={() => strip.move(current.id, at + 1)}
				><Icon icon="forward" /> Move right</Button
			>
			{#if current.over}<Button variant="secondary" onclick={() => (current.over = null)}>Nothing on top</Button>{/if}
			<Button variant="ghost" class="ml-auto" onclick={() => strip.remove(current.id)}><Icon icon="delete" /> Remove</Button>
		</div>
	{/if}
</section>
