<script lang="ts">
	/**
	 * Draws the cases of `render/cases`, the same as `just render run`, and
	 * lays them beside the pictures kept from before. Here they go the lab's
	 * own way: through the plugin and in WebView2.
	 */
	import { onMount } from 'svelte';
	import { invoke } from '@tauri-apps/api/core';
	import { Button, Progress, Section, Select, StatusBadge, type StatusTone } from '@veelume/ui';
	import { tauriSource } from '@veelume/sc-render/tauri';
	import Column from '$lib/components/Column.svelte';
	import Workbench from '$lib/components/Workbench.svelte';
	import { commands } from '$lib/bindings';
	import { Artist, nameOf, type Case } from '$lib/checks/draw';
	import { diff } from '$lib/checks/pictures';
	import { SPHERES, madeUp } from '$lib/checks/spheres';
	import { Drawing, answer } from '$lib/drawing.svelte';
	import { storedChoice } from '$lib/stored.svelte';
	import figures from '../../../render/cases/figures.json';
	import items from '../../../render/cases/items.json';
	import ships from '../../../render/cases/ships.json';

	const SETS = {
		items: { label: 'Items', cases: items as Case[] },
		figures: { label: 'Figures', cases: figures as Case[] },
		ships: { label: 'Ships', cases: ships as Case[] },
		materials: { label: 'Made-up materials', cases: SPHERES.map((sphere): Case => ({ sphere, size: [400, 400] })) }
	};
	type Id = keyof typeof SETS;
	/** Of 255, how far a pixel may be off and still count as equal. */
	const TOLERANCE = 2;

	interface Result {
		name: string;
		png?: string;
		before?: string;
		/** Where the two differ, eight times as strong. */
		difference?: string;
		verdict: string;
		tone: StatusTone;
		detail?: string;
	}

	const drawing = new Drawing();
	const set = storedChoice('checks.set', Object.keys(SETS) as Id[]);
	/** The set the results are of. */
	let shown = $state<Id>(set.value);
	let results = $state.raw<Result[]>([]);
	let count = $state(0);
	let kept = $state(false);
	let selected = $state(0);
	let easel: HTMLDivElement;
	let artist: Artist | null = null;
	const done = $derived(!drawing.busy && results.length > 0);
	const many = (tone: StatusTone) => results.filter((r) => r.tone === tone).length;
	const summary = $derived(
		many('destructive')
			? `${many('destructive')} of ${results.length} need a look.`
			: many('warning')
				? `${many('warning')} of ${results.length} are new, with nothing to compare them with yet.`
				: `Nothing changed in ${many('success')} pictures.`
	);

	async function check(artist: Artist, k: Case, name: string, before: string | undefined): Promise<Result> {
		try {
			const shot = await artist.shot(k);
			if ('skipped' in shot) return { name, verdict: 'Skipped', tone: 'neutral', detail: shot.skipped };
			const { png, errors, ms, log } = shot;
			drawing.log = [...drawing.log, `${name}: ${ms} ms`, ...log.map((l) => `  ${l}`)];
			if (errors.length) return { name, png, before, verdict: 'Broken', tone: 'destructive', detail: errors.join('\n') };
			if (!before) return { name, png, verdict: 'New', tone: 'warning', detail: 'There is no picture from before.' };
			const d = await diff(before, png, TOLERANCE);
			if (d.sizes) return { name, png, before, verdict: 'Different size', tone: 'destructive', detail: d.sizes };
			const detail = d.same ? undefined : `${d.over} % of the pixels are off by more than ${TOLERANCE} of 255, at most by ${d.max}.`;
			return { name, png, before, difference: d.picture, verdict: d.equal ? 'Same' : 'Changed', tone: d.equal ? 'success' : 'destructive', detail };
		} catch (e) {
			return { name, before, verdict: 'Failed', tone: 'destructive', detail: e instanceof Error ? e.message : String(e) };
		}
	}

	const run = () =>
		drawing.run(async (current) => {
			const id = set.value;
			const { cases } = SETS[id];
			[shown, results, count, kept, selected, drawing.log] = [id, [], cases.length, false, 0, []];
			const before = new Map((await answer(commands.checksBefore(id))).map((p) => [p.name, p.png]));
			const mine = (artist = new Artist({
				command: (name, args) => invoke(name, args),
				source: id === 'materials' ? madeUp : tauriSource(),
				canvas() {
					const canvas = document.createElement('canvas');
					easel.replaceChildren(canvas);
					return canvas;
				}
			}));
			try {
				for (const [i, k] of cases.entries()) {
					const name = nameOf(k, i);
					const result = await check(mine, k, name, before.get(name));
					if (!current()) return;
					results = [...results, result];
				}
			} finally {
				mine.dispose();
			}
		});

	async function keep() {
		try {
			for (const { name, png } of results) if (png) await answer(commands.checksKeep(shown, { name, png }));
			kept = true;
		} catch (e) {
			drawing.fail(e);
		}
	}

	onMount(() => () => {
		// Ends a run, which then disposes of its own.
		drawing.run(async () => {});
		artist?.dispose();
	});

	const current = $derived(results[selected]);
	const pictures = $derived(
		current
			? [
					{ label: 'Before', png: current.before },
					{ label: 'Now', png: current.png },
					{ label: 'Difference, 8 times as strong', png: current.difference }
				].filter((p) => p.png)
			: []
	);
</script>

<!-- Where the cases are drawn: on the page and laid out, as the views want it, but not to be seen. -->
<div bind:this={easel} class="pointer-events-none fixed top-0 left-0 -z-10 h-px w-px overflow-hidden opacity-0" aria-hidden="true"></div>

<Workbench id="checks" title="Check" {drawing}>
	{#snippet lists()}
		<Column label="Pictures" width="w-80">
			<ul class="min-h-0 flex-1 overflow-y-auto">
				{#each results as r, i (r.name)}
					<li class="border-b border-border last:border-b-0">
						<button
							type="button"
							class="flex min-h-(--row) w-full items-center gap-(--gap) px-(--pad) py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring
							       focus-visible:outline-none focus-visible:ring-inset {i === selected ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'}"
							aria-pressed={i === selected}
							onclick={() => (selected = i)}
						>
							<span class="min-w-0 flex-1 truncate" data-tip={r.name}>{r.name}</span>
							<StatusBadge status={r.verdict} map={{ [r.verdict]: { label: () => r.verdict, tone: r.tone } }} />
						</button>
					</li>
				{:else}
					<li class="p-(--pad) text-muted-foreground">{drawing.busy ? 'Drawing the first picture…' : 'Run a set to see its pictures.'}</li>
				{/each}
			</ul>
		</Column>
	{/snippet}

	{#snippet view()}
		<div class="h-full overflow-auto rounded-lg border border-border bg-card p-(--pad) text-sm">
			{#if current}
				{#if current.detail}<p class="mb-3 whitespace-pre-line select-text">{current.detail}</p>{/if}
				<div class="grid grid-cols-[repeat(auto-fit,minmax(20rem,1fr))] gap-3">
					{#each pictures as p (p.label)}
						<figure class="grid content-start gap-1">
							<figcaption class="text-xs text-muted-foreground">{p.label}</figcaption>
							<img src="data:image/png;base64,{p.png}" alt="{current.name}, {p.label}" class="w-full rounded-md border border-border bg-[#1c2632]" />
						</figure>
					{/each}
				</div>
			{/if}
		</div>
	{/snippet}

	{#snippet pane()}
		<Section title="What to draw" note="Compared with the pictures kept last on this computer. They stay out of the repository.">
			<Select
				class="w-full"
				label="Set"
				options={Object.entries(SETS).map(([value, s]) => ({ value, label: s.label, detail: String(s.cases.length) }))}
				value={set.value}
				disabled={drawing.busy}
				onchange={(v) => (set.value = v as Id)}
			/>
			<Button class="w-full" disabled={drawing.busy} onclick={run}>Draw and compare</Button>
			{#if drawing.busy}
				<Progress value={results.length} max={count} label={SETS[shown].label} detail="{results.length} of {count}" />
			{:else if done}
				<p>{summary}</p>
				<Button variant="secondary" class="w-full" disabled={kept} onclick={keep}>{kept ? 'Kept' : 'Compare with these from now on'}</Button>
			{/if}
		</Section>
	{/snippet}
</Workbench>
