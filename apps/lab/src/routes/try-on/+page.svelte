<script lang="ts">
	import { onMount } from 'svelte';
	import { X } from 'lucide-svelte';
	import { Button, Picker, Segmented, Surface, storedValue } from '@veelume/ui';
	import { AXIS_LOCKS, STAGES, VIEW_HINT, type AxisLock, type Cell } from '@veelume/sc-render';
	import { Viewport } from '@veelume/sc-render/svelte';
	import { tauriSource } from '@veelume/sc-render/tauri';
	import MotionList from '$lib/components/MotionList.svelte';
	import RenderLog from '$lib/components/RenderLog.svelte';
	import {
		commands,
		type Body,
		type CharacterFile,
		type ChildSpec,
		type InventoryNode,
		type ItemSummary,
		type PartLook
	} from '$lib/bindings';

	/**
	 * Armor and clothing tried on, slot by slot, by a shop mannequin or the
	 * player's character. What fits together is decided in Rust (`try_on`): it
	 * says which of the worn items came off, and the page follows.
	 */
	type Slot = { id: string; label: string; types: string[] };
	const GROUPS: { label: string; slots: Slot[] }[] = [
		{
			label: 'Head',
			slots: [
				{ id: 'hat', label: 'Hat', types: ['Char_Clothing_Hat'] },
				{ id: 'eyes', label: 'Eyewear', types: ['Char_Accessory_Eyes'] }
			]
		},
		{
			label: 'Clothing',
			slots: [
				{ id: 'shirt', label: 'Shirt', types: ['Char_Clothing_Torso_0'] },
				{ id: 'jacket', label: 'Jacket', types: ['Char_Clothing_Torso_1'] },
				{ id: 'belt', label: 'Belt', types: ['Char_Clothing_Torso_2'] },
				{ id: 'hands', label: 'Gloves', types: ['Char_Clothing_Hands'] },
				{ id: 'trousers', label: 'Trousers', types: ['Char_Clothing_Legs'] },
				{ id: 'shoes', label: 'Shoes', types: ['Char_Clothing_Feet'] }
			]
		},
		{
			label: 'Armor',
			slots: [
				{ id: 'undersuit', label: 'Undersuit', types: ['Char_Armor_Undersuit'] },
				{ id: 'helmet', label: 'Helmet', types: ['Char_Armor_Helmet'] },
				{ id: 'chest', label: 'Chest', types: ['Char_Armor_Torso'] },
				{ id: 'arms', label: 'Arms', types: ['Char_Armor_Arms'] },
				{ id: 'legs', label: 'Legs', types: ['Char_Armor_Legs'] },
				{ id: 'backpack', label: 'Backpack', types: ['Char_Armor_Backpack', 'Char_Clothing_Backpack'] }
			]
		}
	];
	const SLOTS = GROUPS.flatMap((g) => g.slots);
	const typeOf = (i: ItemSummary) => i.kind.split('/')[0];
	const slotOf = (i: ItemSummary) => SLOTS.find((s) => s.types.includes(typeOf(i)));

	let cell = $state<Cell | null>(null);
	/** Every item that goes in a slot, by GUID. */
	let wearables = $state.raw(new Map<string, ItemSummary>());
	let slot = $state<Slot>(SLOTS[0]);
	/** GUIDs, in the order they were put on: the last one wins. */
	let worn = $state<string[]>([]);
	const wornIn = $derived(
		new Map(worn.flatMap((g) => (wearables.has(g) ? [[slotOf(wearables.get(g)!)?.id, wearables.get(g)!]] : [])))
	);
	/** The slot's items with a name of their own; test records have none. */
	const choices = $derived(
		[...wearables.values()].filter(
			(i) => slot.types.includes(typeOf(i)) && i.label !== i.record && !i.label.includes('PLACEHOLDER')
		)
	);

	let figure = $state<'mannequin' | 'character'>('mannequin');
	let body = $state<Body>('Female');
	let character = $state.raw<InventoryNode | null>(null);
	/** Why there is no character to dress. */
	let characterError = $state<string | null>(null);
	let looks = new Map<string, PartLook>();

	let loading = $state(true);
	let busy = $state(false);
	let error = $state<string | null>(null);
	/** What the last change did beyond what was asked. */
	let notice = $state<string | null>(null);
	let log = $state<string[]>([]);

	let view = $state<HTMLDivElement>();
	/**
	 * Width / height to frame a standing figure in: the view's, but no narrower than the figure. The
	 * cell fits itself into a narrower view, and fills it again once that grows.
	 */
	const viewAspect = () =>
		view?.clientHeight ? Math.min(3 / 4, Math.max(0.35, view.clientWidth / view.clientHeight)) : 3 / 4;
	/** The name of the stage the figure stands on; empty for the plain cell. */
	const stageName = storedValue('try-on.stage', '', (v): v is string => typeof v === 'string');
	$effect(() => {
		const stage = STAGES.find((s) => s.name === stageName.value) ?? null;
		cell?.setStage(stage).catch((e) => (error = `This scene cannot be shown: ${e}`));
	});
	/** Whether the character looks at the viewer; a mannequin never does. */
	const looksAtMe = storedValue('try-on.look', true, (v): v is boolean => typeof v === 'boolean');
	$effect(() => cell?.lookAtViewer(looksAtMe.value));
	const LIGHTS = { lightScale: 2, ambient: 0.15, toneMap: 'linear' as const, rimScale: 1, env: 2 };

	function childrenOf(n: InventoryNode): ChildSpec[] {
		return n.attached
			.filter((c) => c.port && c.guid)
			.map((c) => ({ port: c.port!, guid: c.guid!, children: childrenOf(c) }));
	}

	const names = (guids: string[]) =>
		new Intl.ListFormat('en').format(guids.map((g) => wearables.get(g)?.label ?? g));

	/** What the figure does: stand still (`null`), the game's `idle`, or one of `clips` by path. */
	let motion = $state<string | null>(null);
	/** One of `clips` laid on top of it for the upper body. */
	let over = $state<string | null>(null);
	/** Which of the two a pick from the list sets. */
	let layer = $state<'body' | 'top'>('body');
	/** The middle column lists animations instead of a slot's items. */
	let browsing = $state(false);
	/** Every animation of the body, once the list was opened. */
	let clips = $state.raw<string[]>([]);
	const fileName = (clip: string | null) =>
		clip?.endsWith('.caf') ? clip.slice(clip.lastIndexOf('/') + 1, -'.caf'.length) : null;
	const clipName = $derived(fileName(motion));
	const motionLabel = $derived(clipName ?? (motion === 'idle' ? 'Idle' : 'Still'));
	const overName = $derived(fileName(over));

	function play(next: string | null, top: string | null) {
		// Something on top needs a body under it.
		motion = top && !next ? 'idle' : next;
		over = top;
		error = null;
		const [m, o] = [motion, over];
		cell?.play(m, o).catch((e) => {
			if (motion === m && over === o) error = `This animation cannot be played: ${e}`;
		});
	}

	async function browse() {
		browsing = true;
		if (!clips.length) await loadClips();
	}

	async function loadClips() {
		const of = body;
		const res = await commands.listMotions(of);
		if (of !== body) return;
		if (res.status === 'ok') clips = res.data;
		else error = res.error;
	}

	/** The same animations for the other body; without one, the idle and nothing on top. */
	async function carryOver(from: Body) {
		// The old list stays up meanwhile, so the search in it does too.
		if (browsing || clipName || over) await loadClips();
		else clips = [];
		const [a, b] = from === 'Female' ? ['/female_v2/', '/male_v7/'] : ['/male_v7/', '/female_v2/'];
		const same = (clip: string) => clips.find((c) => c === clip.replaceAll(a, b)) ?? null;
		if (motion && clipName) motion = same(motion) ?? 'idle';
		if (over) over = same(over);
	}

	/** Bumped per request; a slower earlier render does not overwrite a newer one. */
	let request = 0;
	let rendered = false;
	/** Dress the figure in `next`; `added` is the piece just picked. */
	async function wear(next: string[], added: string | null = null) {
		worn = next;
		if (!cell) return;
		const mine = ++request;
		busy = true;
		error = null;
		notice = null;
		try {
			const who =
				figure === 'character' && character?.guid
					? { port: '', guid: character.guid, children: childrenOf(character) }
					: null;
			const res = await commands.tryOn(body, who, next);
			if (res.status !== 'ok') throw new Error(res.error);
			if (mine !== request || !cell) return;
			const { scene, left_out } = res.data;
			worn = next.filter((g) => !left_out.includes(g));
			notice = describe(left_out, added);
			// An animation that cannot be read must not keep the clothes off; `show` logs it.
			await cell.play(motion, over).catch(() => {});
			const shown = await cell.show({ ...scene, aspect: viewAspect() }, LIGHTS, rendered, who ? looks : undefined);
			if (mine !== request) return;
			log = shown;
			rendered = true;
		} catch (e) {
			if (mine === request) error = String(e);
		} finally {
			if (mine === request) busy = false;
		}
	}

	function describe(leftOut: string[], added: string | null): string | null {
		if (added && leftOut.includes(added)) {
			const needs = slotOf(wearables.get(added)!)?.id === 'backpack' ? ' It needs chest armor that takes a backpack.' : '';
			return `There is no place for ${names([added])}.${needs}`;
		}
		// Swapping a piece for another in its slot needs no word.
		const into = added ? slotOf(wearables.get(added)!) : undefined;
		const off = leftOut.filter((g) => !wearables.has(g) || slotOf(wearables.get(g)!) !== into);
		return off.length ? `Taken off: ${names(off)}.` : null;
	}

	function pick(item: ItemSummary) {
		const rest = worn.filter((g) => g !== item.guid);
		if (rest.length < worn.length) wear(rest);
		else wear([...rest, item.guid], item.guid);
	}

	/** Dress another figure in the same outfit. */
	async function change(f: typeof figure, b: Body) {
		const from = body;
		// The character shifts and breathes; a mannequin stands still unless told otherwise.
		if (f !== figure && !clipName && !over) motion = f === 'character' ? 'idle' : null;
		figure = f;
		body = b;
		rendered = false;
		if (b !== from) await carryOver(from);
		await wear(worn);
	}

	/** What the character has on in the inventory dump. */
	function ownOutfit(): string[] {
		const out: string[] = [];
		const walk = (n: InventoryNode) => {
			for (const c of n.attached) {
				if (c.guid && wearables.has(c.guid)) out.push(c.guid);
				walk(c);
			}
		};
		if (character) walk(character);
		return out;
	}

	async function loadCharacter() {
		const res = await commands.loadCharacter(null);
		if (res.status !== 'ok') characterError = res.error;
		else if (!res.data?.guid) characterError = 'The inventory dump has no player character.';
		else character = res.data;
		const files = await commands.listCharacterFiles();
		if (files.status !== 'ok') return;
		saved = files.data;
		await loadLook();
	}

	/** Saved characters (`.chf`), newest first: the face, skin and hair to give the figure. */
	let saved = $state<CharacterFile[]>([]);
	/** The one the user picked last, else the newest: the game does not say which is in use. */
	const lookName = storedValue('character.look', '', (v): v is string => typeof v === 'string');
	const look = $derived(saved.find((f) => f.name === lookName.value) ?? saved[0]);

	async function loadLook() {
		if (!look) return;
		const res = await commands.characterLook(look.path);
		if (res.status === 'ok') {
			looks = new Map(res.data.parts.map((p) => [p.item, p]));
			if (res.data.notes.length) error = res.data.notes.join('\n');
		} else error = res.error;
	}

	async function setLook(name: string) {
		lookName.value = name;
		await loadLook();
		await wear(worn);
	}

	let axisLock = $state<AxisLock>('turn');
	const paneOpen = storedValue('try-on.pane.open', false, (v): v is boolean => typeof v === 'boolean');
	const paneWidth = storedValue<number | null>(
		'try-on.pane.width',
		null,
		(v): v is number | null => v === null || typeof v === 'number'
	);

	onMount(() => {
		(async () => {
			busy = true;
			const [items] = await Promise.all([commands.listItems(), loadCharacter()]);
			loading = false;
			busy = false;
			if (items.status !== 'ok') {
				error = items.error;
				return;
			}
			wearables = new Map(items.data.filter(slotOf).map((i) => [i.guid, i]));
			await wear([]);
		})();
	});
</script>

<Surface.Supporting
	title="Try on"
	open={paneOpen.value}
	onopen={(next) => (paneOpen.value = next)}
	width={paneWidth.value}
	onresize={(next) => (paneWidth.value = next)}
>
	{#snippet main()}
		<div class="flex h-full min-h-0 gap-3 p-3">
			<aside class="flex w-56 shrink-0 flex-col overflow-hidden rounded-lg border bg-card text-sm">
				<div class="grid shrink-0 gap-2 border-b p-3">
					<Segmented
						options={[
							{ value: 'mannequin', label: 'Mannequin' },
							{ value: 'character', label: 'Character' }
						]}
						value={figure}
						disabled={!character}
						onchange={(v) => change(v as typeof figure, body)}
					/>
					{#if characterError}
						<p class="text-xs break-words text-muted-foreground">No character to dress: {characterError}</p>
					{/if}
					<Segmented
						options={[
							{ value: 'Female', label: 'Female' },
							{ value: 'Male', label: 'Male' }
						]}
						value={body}
						onchange={(v) => change(figure, v as Body)}
					/>
					{#if figure === 'character' && saved.length}
						<label class="grid gap-1 text-xs text-muted-foreground">
							Saved character
							<select
								class="h-8 w-full rounded-md border bg-background px-2 text-sm text-foreground"
								value={look?.name}
								onchange={(e) => setLook(e.currentTarget.value)}
							>
								{#each saved as f (f.path)}
									<option value={f.name}>{f.name}</option>
								{/each}
							</select>
						</label>
					{/if}
				</div>
				<div class="min-h-0 flex-1 overflow-y-auto p-2">
					<button
						type="button"
						class="block w-full rounded-md px-2 py-1 text-left {browsing ? 'bg-accent' : 'hover:bg-accent/50'}"
						aria-pressed={browsing}
						onclick={browse}
					>
						<span class="block">Animation</span>
						<span class="block truncate text-xs text-muted-foreground" title={overName ?? motionLabel}>{overName ?? motionLabel}</span>
					</button>
					{#each GROUPS as g (g.label)}
						<h3 class="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{g.label}</h3>
						<ul>
							{#each g.slots as s (s.id)}
								{@const item = wornIn.get(s.id)}
								<li class="flex items-center rounded-md {!browsing && slot === s ? 'bg-accent' : 'hover:bg-accent/50'}">
									<button
										type="button"
										class="min-w-0 flex-1 px-2 py-1 text-left"
										aria-pressed={!browsing && slot === s}
										onclick={() => {
											slot = s;
											browsing = false;
										}}
									>
										<span class="block">{s.label}</span>
										<span class="block truncate text-xs text-muted-foreground" title={item?.label}>
											{item?.label ?? 'Empty'}
										</span>
									</button>
									{#if item}
										<button
											type="button"
											class="p-2 text-muted-foreground hover:text-foreground"
											aria-label="Take off {item.label}"
											title="Take off"
											onclick={() => pick(item)}><X class="size-4" /></button
										>
									{/if}
								</li>
							{/each}
						</ul>
					{/each}
				</div>
				<div class="grid shrink-0 gap-2 border-t p-3">
					<Button variant="outline" disabled={!character || loading} onclick={() => wear(ownOutfit())}>
						Wear my character's outfit
					</Button>
					<Button variant="outline" disabled={!worn.length} onclick={() => wear([])}>Take everything off</Button>
				</div>
			</aside>
			<section
				class="flex shrink-0 flex-col overflow-hidden rounded-lg border bg-card text-sm {browsing ? 'w-80' : 'w-64'}"
			>
				<div class="flex h-12 shrink-0 items-center justify-between border-b px-3">
					<h2 class="font-semibold">{browsing ? 'Animation' : slot.label}</h2>
					{#if browsing}
						<Segmented
							options={[
								{ value: 'body', label: 'Body' },
								{ value: 'top', label: 'On top' }
							]}
							value={layer}
							onchange={(v) => (layer = v as typeof layer)}
						/>
					{:else}
						<span class="text-xs text-muted-foreground tabular-nums">{choices.length}</span>
					{/if}
				</div>
				{#if browsing}
					<div class="flex shrink-0 items-center gap-3 border-b p-3">
						{#if layer === 'body'}
							<p class="min-w-0 flex-1 text-xs text-muted-foreground">What the whole body does.</p>
							<Segmented
								options={[
									{ value: 'idle', label: 'Idle' },
									{ value: 'still', label: 'Still' }
								]}
								value={clipName ? '' : (motion ?? 'still')}
								onchange={(v) => play(v === 'idle' ? 'idle' : null, v === 'idle' ? over : null)}
							/>
						{:else}
							<p class="min-w-0 flex-1 text-xs text-muted-foreground">
								Laid over it for the upper body, such as a carried weapon.
							</p>
							<Button variant="outline" disabled={!over} onclick={() => play(motion, null)}>None</Button>
						{/if}
					</div>
				{/if}
				{#if browsing && clips.length}
					<MotionList
						{clips}
						playing={layer === 'body' ? motion : over}
						onplay={(clip) => (layer === 'body' ? play(clip, over) : play(motion, clip))}
					/>
				{:else if browsing}
					<p class="p-3 text-muted-foreground">Loading the animations…</p>
				{:else if loading}
					<p class="p-3 text-muted-foreground">Loading the items…</p>
				{:else}
					{#key slot.id}
						<Picker
							class="flex-1"
							items={choices}
							key={(i) => i.guid}
							label={(i) => i.label}
							searchIn={(i) => [i.label, i.record]}
							onpick={([i]) => pick(i)}
						>
							{#snippet row({ item, pick: choose })}
								{@const on = worn.includes(item.guid)}
								<button
									type="button"
									class="block w-full border-b px-3 py-2 text-left last:border-b-0
									       {on ? 'bg-primary/15' : 'hover:bg-accent'}"
									aria-pressed={on}
									onclick={choose}
								>
									<span class="block truncate" title={item.label}>{item.label}</span>
									<span class="block truncate font-mono text-xs text-muted-foreground" title={item.record}>
										{item.record}
									</span>
								</button>
							{/snippet}
						</Picker>
					{/key}
				{/if}
			</section>
			<div bind:this={view} class="relative min-w-0 flex-1">
				<Viewport source={tauriSource()} bind:cell {axisLock} {busy} class="rounded-lg border bg-[#1c2632]" />
				{#if clipName || overName}
					<!-- Selectable: a pick for an app is told by its name. -->
					<dl
						class="absolute top-3 left-3 grid max-w-[calc(100%-1.5rem)] gap-1 rounded-md border bg-card/90 px-3 py-2 text-sm
						       break-words select-text"
					>
						<div>
							{#if overName}<dt class="text-xs text-muted-foreground">Body</dt>{/if}
							<dd>{motionLabel}</dd>
						</div>
						{#if overName}
							<div>
								<dt class="text-xs text-muted-foreground">On top</dt>
								<dd>{overName}</dd>
							</div>
						{/if}
					</dl>
				{/if}
				{#if error || notice}
					<p
						role="status"
						class="pointer-events-none absolute inset-x-3 bottom-3 rounded-md border bg-card/90 px-3 py-2 text-sm
						       {error ? 'text-destructive' : ''}"
					>
						{error ?? notice}
					</p>
				{/if}
			</div>
		</div>
	{/snippet}
	{#snippet pane()}
		<!-- A fixed column: nothing here scrolls but the log. -->
		<div class="flex h-full min-w-0 flex-col gap-5 overflow-hidden text-sm">
			<section class="grid gap-3">
				<h3 class="font-medium">View</h3>
				<p class="text-xs text-muted-foreground">{VIEW_HINT}.</p>
				<Segmented
					options={AXIS_LOCKS.map((l) => ({ value: l.value, label: l.label }))}
					value={axisLock}
					onchange={(v) => (axisLock = v as AxisLock)}
				/>
			</section>
			<section class="grid gap-3">
				<h3 class="font-medium">Scene</h3>
				<Segmented
					options={[{ value: '', label: 'Inventory' }, ...STAGES.map((s) => ({ value: s.name, label: s.name }))]}
					value={stageName.value}
					onchange={(v) => (stageName.value = v)}
				/>
			</section>
			{#if figure === 'character'}
				<section class="grid gap-3">
					<h3 class="font-medium">Looks</h3>
					<Segmented
						options={[
							{ value: 'viewer', label: 'At me' },
							{ value: 'ahead', label: 'Ahead' }
						]}
						value={looksAtMe.value ? 'viewer' : 'ahead'}
						onchange={(v) => (looksAtMe.value = v === 'viewer')}
					/>
				</section>
			{/if}
			<RenderLog lines={log} {error} />
		</div>
	{/snippet}
</Surface.Supporting>
