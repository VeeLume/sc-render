<script lang="ts">
	import { tick } from 'svelte';
	import { Button, Icon, SearchField, Select, createWindow, getKitContext } from '@veelume/ui';

	/**
	 * Every animation of a body, to find by folder or by any words of its
	 * path. Arrow keys step through the list and play each one.
	 */
	let {
		clips,
		playing,
		onplay,
		onadd
	}: {
		/** `.caf` paths; those packed in a `.dba` have it and a `#` in front. */
		clips: string[];
		playing: string | null;
		onplay: (clip: string) => void;
		/** Offers to add each one somewhere, too: with its button, or Enter from the search. */
		onadd?: (clip: string) => void;
	} = $props();

	const kit = getKitContext();

	/** Below the body's folder: `animations/characters/human/<body>/`. */
	const inBody = (clip: string) => clip.slice(clip.indexOf('#') + 1).split('/').slice(4);
	const nameOf = (clip: string) => clip.slice(clip.lastIndexOf('/') + 1, -'.caf'.length);
	const folderOf = (clip: string) => inBody(clip).slice(0, -1).join('/');
	/** `ai` holds most of them, so its folders are listed one level deeper. */
	const groupOf = (clip: string) => {
		const parts = inBody(clip).slice(0, -1);
		return parts.slice(0, parts[0] === 'ai' ? 2 : 1).join('/');
	};

	let search = $state('');
	let folder = $state('');
	let list = $state<HTMLUListElement>();

	const folders = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const c of clips) counts.set(groupOf(c), (counts.get(groupOf(c)) ?? 0) + 1);
		return [...counts].filter(([f]) => f).sort(([a], [b]) => a.localeCompare(b));
	});
	const found = $derived.by(() => {
		const words = search.toLowerCase().split(/\s+/).filter(Boolean);
		// A folder only one body has must not leave the other's list empty.
		const inside = folders.some(([f]) => f === folder) ? folder : '';
		return clips.filter((c) => {
			if (inside && groupOf(c) !== inside) return false;
			const path = inBody(c).join('/');
			return words.every((w) => path.includes(w));
		});
	});
	// Only the rows in sight are drawn; there are thousands.
	const win = createWindow(() => found.length, { estimate: 52 });

	$effect(() => {
		void found;
		win.scrollTo(0);
	});

	async function step(e: KeyboardEvent) {
		if (e.key === 'Enter' && onadd && playing && e.target instanceof HTMLInputElement) return onadd(playing);
		const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
		if (!by) return;
		e.preventDefault();
		const at = found.indexOf(playing ?? '');
		const next = at < 0 ? 0 : at + by;
		if (!found[next]) return;
		onplay(found[next]);
		win.scrollTo(next);
		await tick();
		list?.querySelector<HTMLButtonElement>(`[data-index="${next}"] button`)?.focus({ preventScroll: true });
	}
</script>

<div class="grid shrink-0 gap-2 border-b border-border px-(--pad) py-(--gap)">
	<SearchField
		label="Search animations"
		placeholder="Words, such as stand salute"
		value={search}
		onsearch={(q) => (search = q)}
		onkeydown={step}
	/>
	<Select
		label="Folder"
		options={[{ value: '', label: 'All folders' }, ...folders.map(([f, n]) => ({ value: f, label: f, detail: kit.format.number(n) }))]}
		value={folder}
		onchange={(v) => (folder = v)}
	/>
	<p class="text-xs text-muted-foreground tabular-nums" role="status">
		{kit.format.number(found.length)}
		{found.length === 1 ? 'animation' : 'animations'}
	</p>
</div>
<div class="min-h-0 flex-1 overflow-y-auto" {@attach win.container}>
	{#if found.length}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<ul bind:this={list} class="relative" style:height={win.active ? `${win.height}px` : undefined} onkeydown={step}>
			{#each found.slice(win.start, win.end) as clip, i (clip)}
				{@const on = clip === playing}
				<li
					data-index={win.start + i}
					{@attach win.item}
					class="flex items-center border-b border-border pr-1 {win.active ? 'absolute inset-x-0 top-0' : ''} {on
						? 'bg-accent text-accent-foreground'
						: 'hover:bg-muted'}"
					style:transform={win.active ? `translateY(${win.tops[i]}px)` : undefined}
					aria-setsize={win.active ? found.length : undefined}
					aria-posinset={win.active ? win.start + i + 1 : undefined}
				>
					<button
						type="button"
						class="block min-h-(--row-double) min-w-0 flex-1 py-1.5 pr-2 pl-(--pad) text-left focus-visible:ring-2 focus-visible:ring-ring
						       focus-visible:outline-none focus-visible:ring-inset"
						aria-pressed={on}
						onclick={() => onplay(clip)}
					>
						<span class="block wrap-break-word">{nameOf(clip)}</span>
						<span class="block text-xs wrap-break-word text-muted-foreground">{folderOf(clip)}</span>
					</button>
					{#if onadd}
						<Button variant="ghost" size="icon" title="Add {nameOf(clip)}" onclick={() => onadd(clip)}><Icon icon="add" /></Button>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="p-6 text-center text-muted-foreground">No animation has all of these words.</p>
	{/if}
</div>
