<script lang="ts">
	/**
	 * A shop mannequin or the player's character: who it is, what it wears,
	 * and how it moves. The items it puts on are tried on in Rust, which says
	 * what came off for them.
	 */
	import { onMount } from 'svelte';
	import { Button, Icon, Loading, Picker, Section, Segmented } from '@veelume/ui';
	import { STAGES, type AxisLock, type Cell, type SceneItem } from '@veelume/sc-render';
	import { Viewport } from '@veelume/sc-render/svelte';
	import { tauriSource } from '@veelume/sc-render/tauri';
	import Column from '$lib/components/Column.svelte';
	import FigurePicker from '$lib/components/FigurePicker.svelte';
	import MotionList from '$lib/components/MotionList.svelte';
	import Parts from '$lib/components/Parts.svelte';
	import TurnControls from '$lib/components/TurnControls.svelte';
	import Workbench from '$lib/components/Workbench.svelte';
	import type { ItemSummary } from '$lib/bindings';
	import { Drawing } from '$lib/drawing.svelte';
	import { clipName, figure } from '$lib/figure.svelte';
	import { INVENTORY_LIGHT } from '$lib/light';
	import { GROUPS, SLOTS, choicesFor, slotOf, type Slot } from '$lib/slots';
	import { storedFlag, storedText } from '$lib/stored.svelte';

	const drawing = new Drawing();
	let cell = $state<Cell | null>(null);
	let loading = $state(true);

	/** What the middle column lists: animations, the parts of the own gear, or a slot's items. */
	let list = $state.raw<'motion' | 'parts' | Slot>(SLOTS[0]);
	const slot = $derived(typeof list === 'object' ? list : null);
	const own = $derived(figure.own && figure.who === 'character');
	const on = $derived(own ? figure.ownOutfit() : figure.worn);
	const wornIn = $derived(
		new Map(
			on.flatMap((g) => {
				const item = figure.wearables.get(g);
				return item ? [[slotOf(item)?.id, item] as const] : [];
			})
		)
	);
	const choices = $derived(slot ? choicesFor(slot, figure.wearables.values()) : []);

	const BIND = 'bind pose';
	/** What the figure does: stand still (`null`), a motion's id, one of the clips by path, or the skeleton's bind pose. */
	let motion = $state<string | null>(null);
	/** One laid on top of it for the upper body. */
	let over = $state<string | null>(null);
	/** Which of the two a pick from the list sets. */
	let layer = $state<'body' | 'top'>('body');
	const picked = $derived(!!motion?.endsWith('.caf'));
	const motionLabel = $derived(motion ? clipName(motion) : 'Still');

	/** The name of the stage the figure stands on; empty for the plain cell. */
	const stageName = storedText('figure.stage');
	$effect(() => {
		const stage = STAGES.find((s) => s.name === stageName.value) ?? null;
		cell?.setStage(stage).catch((e) => drawing.fail(`This scene cannot be shown: ${e}`));
	});
	/** Whether the character looks at the viewer; a mannequin never does. */
	const looksAtMe = storedFlag('figure.looksAtMe', true);
	$effect(() => cell?.lookAtViewer(looksAtMe.value));

	let box = $state<HTMLDivElement>();
	/**
	 * Width / height to frame a standing figure in: the view's, but no narrower than the figure. The
	 * cell fits itself into a narrower view, and fills it again once that grows.
	 */
	const viewAspect = () => (box?.clientHeight ? Math.min(3 / 4, Math.max(0.35, box.clientWidth / box.clientHeight)) : 3 / 4);

	/** Draw the figure as set; with `keepView`, from where it is looked at now. */
	const show = (keepView: boolean, added: string | null = null) =>
		drawing.run(async (current) => {
			if (!cell) return;
			const dressed = await figure.dress(current, added);
			if (!dressed || !cell) return;
			drawing.notice = dressed.notice;
			// An animation that cannot be read must not keep the clothes off; `show` logs it.
			await cell.play(motion === BIND ? null : motion, over).catch(() => {});
			const scene = { ...dressed.scene, aspect: viewAspect() };
			const log = await cell.show(scene, INVENTORY_LIGHT, keepView, dressed.looks, motion === BIND ? false : undefined);
			if (!current()) return;
			drawing.log = log;
			shown = scene;
			express();
		});

	let shown: SceneItem | null = null;
	/** Whose face plays, and with which animation. */
	let expressed = '';
	/** Have the face go along with the animation, where the game has one for it. */
	function express() {
		const m = motion;
		const wanted = [figure.who, figure.body, figure.look, m].join('|');
		if (!shown || wanted === expressed) return;
		expressed = wanted;
		cell?.playFace(null);
		if (!m) return;
		figure
			.faceFor(m, shown)
			.then((face) => wanted === expressed && cell?.playFace(face))
			.catch((e) => wanted === expressed && drawing.fail(`This animation's face cannot be played: ${e}`));
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	/** Several parts switched quickly are drawn once. */
	function showSoon() {
		clearTimeout(timer);
		timer = setTimeout(() => show(true), 250);
	}

	function wear(next: string[], added: string | null = null) {
		figure.own = false;
		figure.worn = next;
		if (list === 'parts') list = SLOTS[0];
		show(true, added);
	}

	function pick(item: ItemSummary) {
		const rest = on.filter((g) => g !== item.guid);
		if (rest.length < on.length) wear(rest);
		else wear([...rest, item.guid], item.guid);
	}

	function wearOwn() {
		figure.own = true;
		figure.who = 'character';
		changed();
	}

	function play(next: string | null, top: string | null) {
		const was = motion;
		// Something on top needs a body under it.
		motion = top && (!next || next === BIND) ? 'idle' : next;
		over = top;
		drawing.error = null;
		if ((motion === BIND) !== (was === BIND)) return show(true);
		const [m, o] = [motion, over];
		if (m === BIND) return;
		express();
		cell?.play(m, o).catch((e) => {
			if (motion === m && over === o) drawing.fail(`This animation cannot be played: ${e}`);
		});
	}

	let [wasWho, wasBody] = [figure.who, figure.body];
	async function changed() {
		// The character shifts and breathes; a mannequin stands still unless told otherwise.
		if (figure.who !== wasWho && !picked && !over) motion = figure.who === 'character' ? 'idle' : null;
		if (figure.who !== 'character' && list === 'parts') list = SLOTS[0];
		if (figure.body !== wasBody && (list === 'motion' || picked || over)) {
			await figure.loadClips().catch((e) => drawing.fail(e));
			motion = motion && motion !== BIND ? (figure.clipFor(motion) ?? 'idle') : motion;
			over = over && figure.clipFor(over);
		}
		const same = figure.who === wasWho && figure.body === wasBody;
		[wasWho, wasBody] = [figure.who, figure.body];
		await show(same);
	}

	function browseMotions() {
		list = 'motion';
		figure.loadClips().catch((e) => drawing.fail(e));
	}

	let lock = $state<AxisLock>('turn');

	onMount(() => {
		drawing.busy = true;
		figure
			.load()
			.then(() => {
				loading = false;
				[wasWho, wasBody] = [figure.who, figure.body];
				if (figure.who === 'character') motion = 'idle';
				return show(false);
			})
			.catch((e) => {
				drawing.busy = false;
				drawing.fail(e);
			});
		return () => clearTimeout(timer);
	});
</script>

{#snippet entry(label: string, value: string, active: boolean, onclick: () => void, item?: ItemSummary)}
	<li class="flex items-center rounded-md {active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'}">
		<button
			type="button"
			class="min-w-0 flex-1 rounded-md px-2 py-1 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			aria-pressed={active}
			{onclick}
		>
			<span class="block">{label}</span>
			<span class="block truncate text-xs text-muted-foreground" data-tip={value}>{value}</span>
		</button>
		{#if item}
			<Button variant="ghost" size="icon" title="Take off {item.label}" onclick={() => pick(item)}><Icon icon="close" /></Button>
		{/if}
	</li>
{/snippet}

<Workbench id="figure" title="Settings" {drawing}>
	{#snippet lists()}
		<Column label="What it wears" width="w-60">
			{#snippet head()}<FigurePicker onchange={changed} />{/snippet}
			<div class="min-h-0 flex-1 overflow-y-auto p-2">
				<ul>
					{@render entry('Animation', over ? clipName(over) : motionLabel, list === 'motion', browseMotions)}
					{#if own}
						{@render entry('Parts', figure.hidden.size ? `${figure.hidden.size} hidden` : 'All shown', list === 'parts', () => (list = 'parts'))}
					{/if}
				</ul>
				{#each GROUPS as g (g.label)}
					<h2 class="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{g.label}</h2>
					<ul>
						{#each g.slots as s (s.id)}
							{@const item = wornIn.get(s.id)}
							{@render entry(s.label, item?.label ?? 'Empty', slot === s, () => (list = s), item)}
						{/each}
					</ul>
				{/each}
			</div>
			{#snippet foot()}
				<Button variant="secondary" disabled={!figure.character || loading || own} onclick={wearOwn}>Own gear</Button>
				<Button variant="ghost" disabled={!on.length && !own} onclick={() => wear([])}>Take everything off</Button>
			{/snippet}
		</Column>
		{#if list === 'motion'}
			<Column label="Animations" width="w-80">
				{#snippet head()}
					<Segmented
						label="What a pick is for"
						options={[
							{ value: 'body', label: 'Whole body' },
							{ value: 'top', label: 'On top' }
						]}
						value={layer}
						onchange={(v) => (layer = v as typeof layer)}
					/>
					{#if layer === 'body'}
						<Segmented
							label="Without an animation"
							options={[
								{ value: 'idle', label: 'Idle' },
								{ value: '', label: 'Still' },
								{ value: BIND, label: 'Bind pose' }
							]}
							value={motion ?? ''}
							onchange={(v) => play(v || null, v === 'idle' ? over : null)}
						/>
					{:else}
						<p class="text-xs text-muted-foreground">Laid over it for the upper body, such as a carried weapon.</p>
						<Button variant="secondary" disabled={!over} onclick={() => play(motion, null)}>Nothing on top</Button>
					{/if}
				{/snippet}
				{#if figure.clips.length}
					<MotionList
						clips={figure.clips}
						playing={layer === 'body' ? motion : over}
						onplay={(clip) => (layer === 'body' ? play(clip, over) : play(motion, clip))}
					/>
				{:else}
					<Loading label="Loading the animations" />
				{/if}
			</Column>
		{:else if list === 'parts' && figure.character}
			<Column label="Parts" width="w-96">
				{#snippet head()}
					<Button
						variant="secondary"
						disabled={!figure.hidden.size}
						onclick={() => {
							figure.hidden.clear();
							showSoon();
						}}>Show all</Button
					>
				{/snippet}
				<div class="min-h-0 flex-1 overflow-auto p-3">
					<Parts root={figure.character} hidden={figure.hidden} onchange={showSoon} />
				</div>
			</Column>
		{:else if slot}
			<Column label={slot.label}>
				{#snippet head()}
					<div class="flex items-center justify-between">
						<h2 class="font-semibold">{slot.label}</h2>
						<span class="text-xs text-muted-foreground tabular-nums">{choices.length}</span>
					</div>
				{/snippet}
				{#if loading}
					<Loading label="Loading the items" />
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
								{@const worn = on.includes(item.guid)}
								<button
									type="button"
									class="block min-h-(--row-double) w-full px-(--pad) py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring
									       focus-visible:outline-none focus-visible:ring-inset {worn ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'}"
									aria-pressed={worn}
									onclick={choose}
								>
									<span class="block truncate">{item.label}</span>
									<span class="block truncate font-mono text-xs text-muted-foreground" data-tip={item.record}>{item.record}</span>
								</button>
							{/snippet}
						</Picker>
					{/key}
				{/if}
			</Column>
		{/if}
	{/snippet}

	{#snippet view()}
		<div bind:this={box} class="h-full">
			<Viewport source={tauriSource()} bind:cell axisLock={lock} busy={drawing.busy} class="rounded-lg border border-border bg-[#1c2632]" />
		</div>
		{#if picked || over}
			<!-- Selectable: a pick for an app is told by its name. -->
			<dl
				class="absolute top-3 left-3 grid max-w-[calc(100%-1.5rem)] gap-1 rounded-md border border-border bg-card px-3 py-2 text-sm break-words
				       select-text"
			>
				<div>
					{#if over}<dt class="text-xs text-muted-foreground">Whole body</dt>{/if}
					<dd>{motionLabel}</dd>
				</div>
				{#if over}
					<div>
						<dt class="text-xs text-muted-foreground">On top</dt>
						<dd>{clipName(over)}</dd>
					</div>
				{/if}
			</dl>
		{/if}
	{/snippet}

	{#snippet pane()}
		<TurnControls bind:lock />
		<Section title="Scene">
			<Segmented
				label="Scene"
				options={[{ value: '', label: 'Inventory' }, ...STAGES.map((s) => ({ value: s.name, label: s.name }))]}
				value={stageName.value}
				onchange={(v) => (stageName.value = v)}
			/>
		</Section>
		{#if figure.who === 'character'}
			<Section title="Looks">
				<Segmented
					label="Looks"
					options={[
						{ value: 'viewer', label: 'At me' },
						{ value: 'ahead', label: 'Ahead' }
					]}
					value={looksAtMe.value ? 'viewer' : 'ahead'}
					onchange={(v) => (looksAtMe.value = v === 'viewer')}
				/>
			</Section>
		{/if}
	{/snippet}
</Workbench>
