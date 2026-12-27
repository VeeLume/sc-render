<script lang="ts">
	/**
	 * Player ships with their stock loadout and interior. The View tab draws
	 * them as the hangar does, sliced on demand. The Damage tab puts the
	 * damage model on top: click the hull to fire a gun at that point (shield,
	 * armour, hull part, penetration, components reached), or pick a component
	 * and see from where it can be hit.
	 */
	import { onMount, untrack } from 'svelte';
	import * as THREE from 'three';
	import {
		Button,
		Facts,
		Placeholder,
		Section,
		Segmented,
		Select,
		Settings,
		Surface,
		Switch,
		ViewTabs,
		createBrowseState,
		getKitContext,
		type Row,
		type SortDef
	} from '@veelume/ui';
	import { Slider } from '@veelume/ui/lab';
	import type { ShipMode, SliceAxis } from '@veelume/sc-render';
	import type { Hangar } from '$lib/hangar';
	import HangarView from '$lib/components/HangarView.svelte';
	import Workbench from '$lib/components/Workbench.svelte';
	import {
		commands,
		type ExposureDirection,
		type HangarShip,
		type ShipComponent,
		type ShotResult,
		type WeaponSummary
	} from '$lib/bindings';
	import { Drawing, answer } from '$lib/drawing.svelte';
	import { storedChoice, storedText } from '$lib/stored.svelte';

	const kit = getKitContext();

	type ShipRow = Row & { guid: string; record: string };

	const browse = createBrowseState({
		q: { kind: 'text' },
		sort: { kind: 'one', default: 'name', narrows: false },
		ship: { kind: 'one', default: '', narrows: false }
	});
	let rows = $state.raw<ShipRow[]>([]);
	let status = $state<'loading' | 'ready' | 'error'>('loading');
	const rowByKey = $derived(new Map(rows.map((r) => [r.key, r])));
	const sorts: SortDef<ShipRow>[] = [{ value: 'name', label: 'Name', compare: (a, b) => a.title.localeCompare(b.title) }];
	const descriptor = $derived({
		sources: () => rows,
		derive: (rs: ShipRow[]) => rs,
		searchIn: (r: ShipRow) => [r.title, r.record, r.subtitle],
		facets: [],
		sorts
	});
	const active = $derived(browse.values.ship || null);

	const drawing = new Drawing();
	const tab = storedChoice('ships.tab', ['view', 'damage']);
	let hangar = $state<Hangar | null>(null);
	let shown = $state.raw<HangarShip | null>(null);

	// The View tab.
	let mode = $state<ShipMode>('holo');
	/** The hull is changing over to another mode. */
	let changing = $state(false);
	let holoOpacity = $state(0.22);
	let showInterior = $state(true);
	let sliceAxis = $state<SliceAxis>('off');
	let sliceAt = $state(0.5);
	let sliceFlip = $state(false);
	const applySlice = () => hangar?.setSlice(sliceAxis, sliceAt, sliceFlip);
	function flip(on: boolean) {
		sliceFlip = on;
		applySlice();
	}
	function showInside(on: boolean) {
		showInterior = on;
		hangar?.setInterior(on);
	}
	/** The locations to show a ship in, id and label; the picked one, `''` for the studio light. */
	let places = $state<[string, string][]>([]);
	const place = storedText('ships.location');
	/** What the view was last given, so another ship does not load it again. */
	let placed: string | null = '';
	async function applyPlace() {
		// Only the materials are lit, so nothing is loaded for the other modes.
		if (!hangar || mode !== 'materials' || place.value === placed) return;
		placed = place.value;
		try {
			await hangar.view.setLocation(placed ? await answer(commands.location(placed)) : null);
		} catch (e) {
			placed = null;
			throw e;
		}
	}

	async function setMode(next: ShipMode) {
		mode = next;
		changing = true;
		drawing.error = null;
		try {
			await hangar?.setMode(next);
			await applyPlace();
		} catch (e) {
			drawing.fail(e);
		} finally {
			if (mode === next) changing = false;
		}
	}

	// The Damage tab.
	let showBoxes = $state(false);
	let allBoxes = $state(false);
	let showShell = $state(false);
	/** What a click does. */
	let tool = $state<'shoot' | 'select'>('shoot');
	let weapons = $state<WeaponSummary[]>([]);
	const weaponPick = storedText('ships.weapon');
	const weapon = $derived(weapons.find((w) => w.record === weaponPick.value) ?? weapons[0] ?? null);
	let armor = $state(1);
	let shield = $state(0);
	let shot = $state.raw<ShotResult | null>(null);
	let selected = $state.raw<ShipComponent | null>(null);
	let exposure = $state.raw<ExposureDirection[] | null>(null);
	/** Penetration the exposure is coloured by: the gun's, else 1.7 m (a cannon of size 5). */
	const reach = $derived(weapon?.penetration ?? 1.7);
	$effect(() => {
		if (selected && exposure) hangar?.showExposure(selected, exposure, reach);
	});

	/** Take the marks of the last shot or component off the ship. */
	function clearDamage() {
		[shot, selected, exposure] = [null, null, null];
		hangar?.clearMarks();
		hangar?.select(null);
	}

	/** Boxes and shell are the Damage tab's. */
	function applyDamage() {
		const on = tab.value === 'damage';
		hangar?.setBoxes(on && showBoxes);
		hangar?.setAllBoxes(allBoxes);
		hangar?.setShell(on && showShell);
	}

	function show({ boxes = showBoxes, all = allBoxes, shell = showShell }) {
		[showBoxes, allBoxes, showShell] = [boxes, all, shell];
		applyDamage();
	}

	function openTab(next: 'view' | 'damage') {
		tab.value = next;
		if (next === 'view') clearDamage();
		applyDamage();
	}

	const render = (row: ShipRow) =>
		drawing.run(async (current) => {
			if (!hangar) return;
			clearDamage();
			const ship = await answer(commands.shipView(row.guid));
			if (!current() || !hangar) return;
			const log = await hangar.show(ship);
			if (!current() || !hangar) return;
			drawing.log = log;
			shown = ship;
			hangar.setHoloOpacity(holoOpacity);
			await hangar.setMode(mode);
			await applyPlace();
			applyDamage();
			hangar.setInterior(showInterior);
			applySlice();
		});

	let lastActive: string | null = null;
	$effect(() => {
		const key = active;
		const row = key ? rowByKey.get(key) : undefined;
		const h = hangar;
		untrack(() => {
			if (!row || !h || key === lastActive) return;
			lastActive = key;
			render(row);
		});
	});

	async function pick(x: number, y: number) {
		if (!hangar || !shown || tab.value !== 'damage') return;
		if (tool === 'select') {
			const i = hangar.componentAt(x, y);
			selectComponent(shown.components.find((c) => c.index === i) ?? null);
			return;
		}
		if (!weapon) return;
		const { origin, direction } = hangar.rayAt(x, y);
		drawing.error = null;
		try {
			const result = await answer(
				commands.shipHit(shown.scene.id, {
					origin: origin.toArray() as [number, number, number],
					direction: direction.toArray() as [number, number, number],
					weapon: weapon.record,
					armor,
					shield
				})
			);
			exposure = null;
			shot = result;
			hangar?.showShot(origin, direction, result);
		} catch (e) {
			drawing.fail(e);
		}
	}

	function selectComponent(c: ShipComponent | null) {
		selected = c;
		exposure = null;
		hangar?.select(c?.index ?? null);
	}

	let sweeping = $state(false);
	async function sweep() {
		if (!shown || !selected) return;
		const of = selected;
		sweeping = true;
		drawing.error = null;
		try {
			const directions = await answer(commands.shipExposure(shown.scene.id, of.index, 1500));
			if (selected !== of) return;
			shot = null;
			exposure = directions;
		} catch (e) {
			drawing.fail(e);
		} finally {
			sweeping = false;
		}
	}

	onMount(() => {
		(async () => {
			try {
				const [ships, guns, spots] = await Promise.all([
					answer(commands.listShips()),
					commands.shipWeapons(),
					commands.listLocations()
				]);
				rows = ships.map((s) => ({ key: s.guid, title: s.label, subtitle: s.listing, guid: s.guid, record: s.record }));
				if (guns.status === 'ok') weapons = guns.data;
				if (spots.status === 'ok') places = spots.data;
				status = 'ready';
			} catch (e) {
				drawing.fail(e);
				status = 'error';
			}
		})();
	});

	const fmt = (n: number, d = 1) => kit.format.number(n, { maximumFractionDigits: d, minimumFractionDigits: d });
	const facts = $derived(
		shown
			? [
					{ label: 'Name', value: shown.scene.label },
					{ label: 'Hull HP', value: fmt(shown.parts.reduce((s, p) => s + p.hp, 0), 0) },
					{ label: 'Damage parts', value: String(shown.parts.filter((p) => p.name).length) },
					{ label: 'Components', value: `${shown.components.filter((c) => c.health != null).length} damageable of ${shown.components.length}` }
				]
			: []
	);
	const partSwatch = (name: string) => {
		const i = hangar?.parts.indexOf(name) ?? -1;
		return i < 0 ? '#6a6f78' : `#${new THREE.Color().setHSL((i * 0.618034) % 1, 0.55, 0.55).getHexString()}`;
	};
	const guns = $derived(
		[...weapons]
			.sort((a, b) => a.size - b.size)
			.map((w) => ({ value: w.record, label: w.label, group: `Size ${w.size}`, detail: w.penetration ? `${fmt(w.penetration, 2)} m` : undefined }))
	);
	const within = $derived(exposure ? exposure.filter((e) => e.depth <= reach).length : 0);
</script>

<Surface.Root {descriptor} {browse} selected={active}>
	<Surface.Split>
		{#snippet list()}
			<Surface.List {status} onselect={(r) => browse.set('ship', r.key)} />
		{/snippet}

		{#snippet detail()}
			<Workbench id="ships" title="Ship" {drawing} padded={false}>
				{#snippet view()}
					<HangarView bind:hangar busy={drawing.busy || changing || sweeping} onpick={pick} />
					{#if !shown && !drawing.busy}
						<!-- The view is dark in light mode, too. -->
						<div class="dark pointer-events-none absolute inset-0 grid">
							<Placeholder>Pick a ship to render it.</Placeholder>
						</div>
					{/if}
				{/snippet}

				{#snippet pane()}
					<!-- The first label lines up with the text below: a tab has 10px beside it. -->
					<div class="shrink-0 border-b border-border px-[calc(var(--pad)-10px)]">
						<ViewTabs
							views={[
								{ value: 'view', label: 'View' },
								{ value: 'damage', label: 'Damage' }
							]}
							view={tab.value}
							onview={(v) => openTab(v as 'view' | 'damage')}
							class="h-(--control)"
						/>
					</div>
					<Section title="Hull" note="Drag to orbit, right-drag to pan, wheel to zoom.">
						<Segmented
							label="How the hull is drawn"
							options={[
								{ value: 'holo', label: 'Holo' },
								{ value: 'materials', label: 'Materials' },
								{ value: 'parts', label: 'Parts' },
								{ value: 'xray', label: 'X-ray' }
							]}
							value={mode}
							onchange={(v) => setMode(v as ShipMode)}
						/>
						{#if mode === 'holo'}
							<Slider
								label="Hull opacity"
								value={holoOpacity}
								onchange={(v) => {
									holoOpacity = v;
									hangar?.setHoloOpacity(v);
								}}
							/>
						{:else if mode === 'materials'}
							<Select
								class="w-full"
								label="Light"
								options={[{ value: '', label: 'Studio light' }, ...places.map(([id, label]) => ({ value: id, label }))]}
								value={place.value}
								onchange={(v) => {
									place.value = v;
									setMode(mode);
								}}
							/>
						{:else if mode === 'parts' && shown}
							<ul class="grid max-h-48 gap-0.5 overflow-y-auto text-xs">
								{#each shown.parts.filter((p) => p.name) as p (p.name)}
									<li class="flex items-center gap-2">
										<span class="size-3 shrink-0 rounded-sm" style="background: {partSwatch(p.name)}"></span>
										<span class="truncate">{p.name}</span>
										<span class="ml-auto text-muted-foreground tabular-nums">{fmt(p.hp, 0)} HP</span>
									</li>
								{/each}
							</ul>
						{/if}
					</Section>

					{#if tab.value === 'view'}
						<Section title="Slice">
							<Segmented
								label="Slice"
								options={[
									{ value: 'off', label: 'Off' },
									{ value: 'z', label: 'Deck' },
									{ value: 'y', label: 'Frame' },
									{ value: 'x', label: 'Side' }
								]}
								value={sliceAxis}
								onchange={(v) => {
									sliceAxis = v as SliceAxis;
									applySlice();
								}}
							/>
							{#if sliceAxis !== 'off'}
								<Slider
									label="Cut at"
									value={sliceAt}
									step={0.005}
									onchange={(v) => {
										sliceAt = v;
										applySlice();
									}}
								/>
								<Settings.Row label="Keep the other side">
									<Switch checked={sliceFlip} onchange={(v) => flip(v)} />
								</Settings.Row>
							{/if}
							<Settings.Row label="Interior" hint="Shows in X-ray, or once the hull is cut.">
								<Switch checked={showInterior} onchange={(v) => showInside(v)} />
							</Settings.Row>
						</Section>
						{#if shown}<Section title="Ship"><Facts {facts} /></Section>{/if}
					{:else}
						<Section title="Show">
							<Settings.Row label="Component boxes">
								<Switch checked={showBoxes} onchange={(v) => show({ boxes: v })} />
							</Settings.Row>
							<Settings.Row label="Those without health, too">
								<Switch checked={allBoxes} disabled={!showBoxes} onchange={(v) => show({ all: v })} />
							</Settings.Row>
							<Settings.Row label="Collision shell" hint="What the shots hit.">
								<Switch checked={showShell} onchange={(v) => show({ shell: v })} />
							</Settings.Row>
						</Section>

						<Section title="A click on the hull">
							<Segmented
								label="A click on the hull"
								options={[
									{ value: 'shoot', label: 'Shoots' },
									{ value: 'select', label: 'Selects a component' }
								]}
								value={tool}
								onchange={(v) => (tool = v as typeof tool)}
							/>
							<Select class="w-full" label="Gun" options={guns} value={weapon?.record ?? ''} placeholder="No guns" onchange={(v) => (weaponPick.value = v)} />
							<Slider label="Armour" value={armor} onchange={(v) => (armor = v)} />
							<Slider label="Shield face" value={shield} onchange={(v) => (shield = v)} />
						</Section>

						{#if shot}
							<Section title="Shot">
								{#if shot.point}
									<Facts
										facts={[
											{ label: 'Part', value: shot.part || 'none' },
											{ label: 'Shield took', value: fmt(shot.shield_taken, 2) },
											{ label: 'Passed', value: fmt(shot.passed, 2) },
											{ label: 'Past armour', value: fmt(shot.after_armor, 2) },
											{ label: 'Armour wear', value: fmt(shot.armor_wear, 2) },
											{ label: 'Hull damage', value: fmt(shot.hull_damage, 2) },
											{ label: 'Penetration', value: `${fmt(shot.depth, 3)} m` }
										]}
									/>
									{#each shot.components as c (c.index)}
										<p class="flex items-center gap-2 text-xs">
											<span class="size-3 shrink-0 rounded-sm bg-[#ff5a4f]"></span>
											{c.label} at {fmt(c.depth, 2)} m takes {fmt(c.damage, 1)}
										</p>
									{:else}
										<p class="text-xs text-muted-foreground">No component reached.</p>
									{/each}
								{:else}
									<p class="text-muted-foreground">Missed the hull.</p>
								{/if}
							</Section>
						{/if}

						{#if selected}
							<Section title="Component">
								<Facts
									facts={[
										{ label: 'Name', value: selected.label },
										{ label: 'Port', value: selected.path, mono: true },
										{ label: 'Type', value: selected.kind || 'unknown' },
										{ label: 'HP', value: selected.health != null ? fmt(selected.health, 0) : 'cannot be damaged' }
									]}
								/>
								<Button variant="secondary" disabled={sweeping} onclick={sweep}>Where can it be hit from?</Button>
								{#if exposure}
									<p class="text-xs text-muted-foreground">
										{within} of {exposure.length} directions reach it within {fmt(reach, 2)} m, drawn in green. The shallowest:
									</p>
									{#each exposure.slice(0, 5) as e, i (i)}
										<p class="text-xs tabular-nums">
											{fmt(e.depth, 2)} m through {e.part ?? 'no part'}, from ({e.direction.map((c) => fmt(-c, 2)).join(', ')})
										</p>
									{/each}
								{/if}
							</Section>
						{/if}
					{/if}
				{/snippet}
			</Workbench>
		{/snippet}
	</Surface.Split>
</Surface.Root>
