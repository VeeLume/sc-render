<script lang="ts">
	import { tick } from 'svelte';
	import { Plus } from 'lucide-svelte';
	import { Select } from '@veelume/ui';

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

	/** Rows drawn at once; there are thousands. */
	const PAGE = 200;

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
	let shown = $state(PAGE);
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

	$effect(() => {
		void found;
		shown = PAGE;
		if (list) list.scrollTop = 0;
	});

	async function step(e: KeyboardEvent) {
		if (e.key === 'Enter' && onadd && playing && e.target instanceof HTMLInputElement) return onadd(playing);
		const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
		if (!by) return;
		e.preventDefault();
		const at = found.indexOf(playing ?? '');
		const next = at < 0 ? 0 : at + by;
		if (!found[next]) return;
		if (next >= shown) shown += PAGE;
		onplay(found[next]);
		await tick();
		list?.querySelectorAll<HTMLButtonElement>('button[data-clip]')[next]?.focus();
	}
</script>

<div class="grid shrink-0 gap-2 border-b p-3">
	<input
		type="text"
		class="h-9 w-full rounded-md border bg-background px-3 text-sm"
		placeholder="Search, e.g. stand salute"
		aria-label="Search animations"
		bind:value={search}
		onkeydown={step}
	/>
	<Select
		label="Folder"
		options={[{ value: '', label: 'All folders' }, ...folders.map(([f, n]) => ({ value: f, label: f, detail: n.toLocaleString('en') }))]}
		value={folder}
		onchange={(v) => (folder = v)}
	/>
	<p class="text-xs text-muted-foreground tabular-nums">{found.length.toLocaleString('en')} {found.length === 1 ? 'animation' : 'animations'}</p>
</div>
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<ul bind:this={list} class="min-h-0 flex-1 overflow-y-auto" onkeydown={step}>
	{#each found.slice(0, shown) as clip (clip)}
		<li class="flex border-b last:border-b-0 {clip === playing ? 'bg-primary/15' : 'hover:bg-accent'}">
			<button
				type="button"
				data-clip
				class="block min-w-0 flex-1 px-3 py-2 text-left"
				aria-pressed={clip === playing}
				onclick={() => onplay(clip)}
			>
				<span class="block break-words">{nameOf(clip)}</span>
				<span class="block text-xs break-words text-muted-foreground">{folderOf(clip)}</span>
			</button>
			{#if onadd}
				<button
					type="button"
					class="px-3 text-muted-foreground hover:text-foreground"
					aria-label="Add {nameOf(clip)}"
					title="Add"
					onclick={() => onadd(clip)}><Plus class="size-4" /></button
				>
			{/if}
		</li>
	{:else}
		<li class="p-6 text-center text-muted-foreground">No animation has all of these words.</li>
	{/each}
	{#if found.length > shown}
		<li class="p-3">
			<button
				type="button"
				class="w-full rounded-md border px-3 py-2 hover:bg-accent"
				onclick={() => (shown += PAGE)}>Show more</button
			>
		</li>
	{/if}
</ul>
