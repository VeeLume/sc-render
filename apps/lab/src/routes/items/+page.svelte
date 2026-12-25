<script lang="ts">
	/**
	 * Every renderable item, and the items of the Starlume inventory dump with
	 * their real attachments, as one list. The selected item renders in the
	 * free space; beside it the supporting pane shows its inventory icon (the
	 * game's framing, untouched by the view controls), facts, render controls
	 * and the render log.
	 */
	import { onMount, untrack } from 'svelte';
	import { Placeholder, Segmented, Surface, createBrowseState, type FacetDef, type Row, type SortDef } from '@veelume/ui';
	import type { AxisLock, Cell } from '@veelume/sc-render';
	import { Viewport } from '@veelume/sc-render/svelte';
	import { tauriSource } from '@veelume/sc-render/tauri';
	import Facts from '$lib/components/Facts.svelte';
	import Section from '$lib/components/Section.svelte';
	import Slider from '$lib/components/Slider.svelte';
	import TurnControls from '$lib/components/TurnControls.svelte';
	import Workbench from '$lib/components/Workbench.svelte';
	import { commands, type Body, type InventoryNode, type SceneItem } from '$lib/bindings';
	import { Drawing, answer } from '$lib/drawing.svelte';
	import { attached, everything } from '$lib/inventory';
	import { INVENTORY_LIGHT } from '$lib/light';

	const SLIDERS = [
		{ key: 'lightScale', label: 'Light scale', min: 0.1, max: 10, step: 0.05, digits: 2 },
		{ key: 'ambient', label: 'Ambient', min: 0, max: 1, step: 0.005, digits: 3 },
		{ key: 'env', label: 'Reflections', min: 0, max: 4, step: 0.05, digits: 2 }
	] as const;

	/** Icon pixels per inventory grid unit. */
	const ICON_UNIT = 56;

	type ItemRow = Row & {
		guid: string;
		record: string;
		/** `Type/SubType`. */
		kind: string;
		/** Set for an inventory item: rendered with its real attachments. */
		node?: InventoryNode;
	};

	const browse = createBrowseState({
		q: { kind: 'text' },
		source: { kind: 'one', default: 'all' },
		type: { kind: 'one', default: 'all' },
		sort: { kind: 'one', default: 'name', narrows: false },
		item: { kind: 'one', default: '', narrows: false }
	});

	let catalogRows = $state.raw<ItemRow[]>([]);
	let inventoryRows = $state.raw<ItemRow[]>([]);
	let status = $state<'loading' | 'ready' | 'error'>('loading');
	const rows = $derived([...inventoryRows, ...catalogRows]);
	const rowByKey = $derived(new Map(rows.map((r) => [r.key, r])));

	const types = $derived([...new Set(catalogRows.map((r) => r.kind.split('/')[0]).filter(Boolean))].sort());
	const sorts: SortDef<ItemRow>[] = [
		{ value: 'name', label: 'Name', compare: (a, b) => a.title.localeCompare(b.title) },
		{ value: 'type', label: 'Type', compare: (a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title) }
	];
	const facets: FacetDef<ItemRow>[] = $derived([
		{
			id: 'source',
			label: 'Source',
			mode: 'one',
			options: [
				{ value: 'all', label: 'All' },
				{ value: 'inventory', label: 'My inventory', test: (r) => !!r.node },
				{ value: 'catalog', label: 'Game data', test: (r) => !r.node }
			]
		},
		{
			id: 'type',
			label: 'Type',
			mode: 'one',
			options: [
				{ value: 'all', label: 'All' },
				...types.map((t) => ({ value: t, label: t, test: (r: ItemRow) => r.kind.split('/')[0] === t }))
			]
		}
	]);
	const descriptor = $derived({
		sources: () => rows,
		derive: (rs: ItemRow[]) => rs,
		searchIn: (r: ItemRow) => [r.title, r.record, r.kind],
		facets,
		sorts
	});

	const active = $derived(browse.values.item || null);

	let cell = $state<Cell | null>(null);
	const drawing = new Drawing();
	let current = $state.raw<SceneItem | null>(null);
	let shownRow = $state.raw<ItemRow | null>(null);
	let icon = $state<string | null>(null);
	let lock = $state<AxisLock>('free');
	/** Armor and clothing are shown for this body. */
	let body = $state<Body>('Female');
	let lights = $state({ ...INVENTORY_LIGHT });

	const render = (row: ItemRow) =>
		drawing.run(async (now) => {
			if (!cell) return;
			// An inventory item with its real attachments.
			const scene = await answer(commands.itemScene(row.guid, row.node ? attached(row.node) : null, body));
			if (!now() || !cell) return;
			const log = await cell.show(scene, lights);
			if (!now()) return;
			[current, shownRow, drawing.log] = [scene, row, log];
			refreshIcon();
		});

	function refreshIcon() {
		if (!cell || !current) return;
		const units = current.grid?.[1] ?? 2;
		icon = cell.capture(units * ICON_UNIT * window.devicePixelRatio).toDataURL('image/png');
	}

	function relight(icon = false) {
		if (!cell || !current) return;
		cell.setLights(current, lights);
		cell.render();
		if (icon) refreshIcon();
	}

	// Selecting a row renders it.
	let lastActive: string | null = null;
	$effect(() => {
		const key = active;
		const row = key ? rowByKey.get(key) : undefined;
		untrack(() => {
			if (!row || !cell || key === lastActive) return;
			lastActive = key;
			render(row);
		});
	});

	async function load() {
		const [items, inventory] = await Promise.all([answer(commands.listItems()), commands.loadInventory(null)]);
		const kindOf = new Map(items.map((i) => [i.guid, i.kind]));
		catalogRows = items.map((i) => ({ key: i.guid, title: i.label, subtitle: i.record, guid: i.guid, record: i.record, kind: i.kind }));
		if (inventory.status === 'ok') {
			inventoryRows = everything(inventory.data).flatMap((n) =>
				n.guid
					? [
							{
								key: `inv:${n.geid}`,
								title: n.label,
								subtitle: n.attached.length ? `With ${n.attached.map((a) => a.label).join(', ')}` : n.record,
								badge: 'Inventory',
								guid: n.guid,
								record: n.record,
								kind: kindOf.get(n.guid) ?? '',
								node: n
							}
						]
					: []
			);
		}
	}

	onMount(() => {
		load().then(
			() => (status = 'ready'),
			(e) => {
				drawing.fail(e);
				status = 'error';
			}
		);
	});

	const facts = $derived(
		current && shownRow
			? [
					{ label: 'Name', value: current.label },
					{ label: 'Record', value: shownRow.record, mono: true },
					{ label: 'Type', value: shownRow.kind || 'unknown' },
					{ label: 'Inventory cell', value: current.grid ? `${current.grid[0]} by ${current.grid[1]}` : 'none' },
					{ label: 'GUID', value: shownRow.guid, mono: true }
				]
			: []
	);
</script>

<Surface.Root {descriptor} {browse} selected={active}>
	<Surface.Split>
		{#snippet list()}
			<Surface.List {status} onselect={(r) => browse.set('item', r.key)} />
		{/snippet}

		{#snippet detail()}
			<Workbench id="items" title="Details" {drawing} padded={false}>
				{#snippet view()}
					<Viewport source={tauriSource()} bind:cell axisLock={lock} busy={drawing.busy} class="rounded-lg border bg-[#1c2632]" />
					{#if !current && !drawing.busy}
						<div class="pointer-events-none absolute inset-0 grid">
							<Placeholder>Pick an item to render it.</Placeholder>
						</div>
					{/if}
				{/snippet}
				{#snippet pane()}
					{#if current}
						<Section title="Inventory icon">
							{#if icon}
								<img
									src={icon}
									alt="{current.label} as its inventory cell shows it"
									class="max-w-full rounded-md border bg-[#1c2632]"
									style="width: {(current.grid?.[0] ?? 2 * current.aspect) * ICON_UNIT}px"
								/>
							{/if}
							<Facts {facts} />
						</Section>
					{/if}
					<TurnControls bind:lock />
					<Section title="Worn by">
						<Segmented
							options={[
								{ value: 'Female', label: 'Female' },
								{ value: 'Male', label: 'Male' }
							]}
							value={body}
							onchange={(v) => {
								body = v as Body;
								if (shownRow) render(shownRow);
							}}
						/>
					</Section>
					<Section title="Lighting">
						{#each SLIDERS as s (s.key)}
							<Slider
								label={s.label}
								bind:value={lights[s.key]}
								min={s.min}
								max={s.max}
								step={s.step}
								digits={s.digits}
								oninput={() => relight()}
								onchange={() => relight(true)}
							/>
						{/each}
					</Section>
				{/snippet}
			</Workbench>
		{/snippet}
	</Surface.Split>
</Surface.Root>
