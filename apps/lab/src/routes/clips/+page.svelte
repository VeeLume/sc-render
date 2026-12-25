<script lang="ts">
	/**
	 * Short clips of a figure for chats: animations put one after the other,
	 * and a file as the chosen app takes it. The dashed square is what the
	 * file shows. The figure is the Figure page's, in what it wears there.
	 */
	import { onMount } from 'svelte';
	import { Button, Segmented, Select } from '@veelume/ui';
	import { STAGES, VIEW_HINT, type Cell } from '@veelume/sc-render';
	import { Viewport } from '@veelume/sc-render/svelte';
	import { tauriSource } from '@veelume/sc-render/tauri';
	import Check from '$lib/components/Check.svelte';
	import Column from '$lib/components/Column.svelte';
	import FigurePicker from '$lib/components/FigurePicker.svelte';
	import MotionList from '$lib/components/MotionList.svelte';
	import Section from '$lib/components/Section.svelte';
	import StripView from '$lib/components/StripView.svelte';
	import Workbench from '$lib/components/Workbench.svelte';
	import { commands } from '$lib/bindings';
	import { STOPPED, makeClip, outlineWidth, toBase64, type Clip, type ClipEncoder } from '$lib/clips/make';
	import { strip } from '$lib/clips/strip.svelte';
	import { FORMATS, TARGETS, bytesText, type ClipFormat } from '$lib/clips/targets';
	import { Drawing, answer } from '$lib/drawing.svelte';
	import { clipName, figure } from '$lib/figure.svelte';
	import { INVENTORY_LIGHT } from '$lib/light';
	import { storedChoice, storedFlag, storedText } from '$lib/stored.svelte';

	const drawing = new Drawing();
	let cell = $state<Cell | null>(null);
	/** The figure stands there, so animations can be played and measured. */
	let ready = $state(false);

	// What it is for.
	const targetId = storedChoice(
		'clips.for',
		TARGETS.map((t) => t.id)
	);
	const target = $derived(TARGETS.find((t) => t.id === targetId.value)!);
	const formatPick = storedText('clips.format');
	const format = $derived(target.formats.find((f) => f === formatPick.value) ?? target.formats[0]);
	const sizePick = storedText('clips.size');
	const size = $derived(target.sizes.find((s) => String(s) === sizePick.value) ?? target.sizes[0]);

	// What is behind the figure: nothing, a colour, or one of the stages by name.
	const COLOUR = 'colour';
	const behind = storedChoice('clips.behind', ['', COLOUR, ...STAGES.map((s) => s.name)]);
	const colour = storedText('clips.colour', '#3b6ea5');
	const onStage = $derived(STAGES.some((s) => s.name === behind.value));
	const background = $derived(behind.value === COLOUR ? colour.value : null);
	const outlined = storedFlag('clips.outline', true);
	const outline = $derived(outlined.value && !onStage);
	const looksAtMe = storedFlag('clips.looksAtMe', true);

	$effect(() => {
		const stage = STAGES.find((s) => s.name === behind.value) ?? null;
		cell?.setStage(stage).catch((e) => drawing.fail(`This scene cannot be shown: ${e}`));
	});
	$effect(() => cell?.lookAtViewer(looksAtMe.value));

	const show = (keepView: boolean) =>
		drawing.run(async (current) => {
			if (!cell) return;
			const dressed = await figure.dress(current);
			if (!dressed || !cell) return;
			drawing.notice = dressed.notice;
			const log = await cell.show({ ...dressed.scene, aspect: 3 / 4 }, INVENTORY_LIGHT, keepView, dressed.looks);
			if (!current()) return;
			drawing.log = log;
			ready = true;
		});

	let body = figure.body;
	async function changed() {
		if (figure.body !== body) {
			body = figure.body;
			trying = null;
			await figure.loadClips().catch((e) => drawing.fail(e));
			const missing: string[] = [];
			for (const b of [...strip.blocks]) {
				const clip = figure.clipFor(b.clip);
				if (clip) [b.clip, b.over] = [clip, b.over && figure.clipFor(b.over)];
				else {
					missing.push(clipName(b.clip));
					strip.remove(b.id);
				}
			}
			await show(false);
			if (missing.length) drawing.notice = `This body does not have ${new Intl.ListFormat('en').format(missing)}.`;
		} else await show(true);
	}

	/** An animation only looked at, instead of the clip. */
	let trying = $state<string | null>(null);
	/** What a pick from the list is for: the clip's next block, or the upper body of the selected one. */
	let layer = $state<'next' | 'top'>('next');
	let seconds = $state(0);
	let time = $state(0);

	// Play the clip as it is now, a moment after the last change to it.
	$effect(() => {
		const { chain } = strip;
		const [view, alone, playable] = [cell, trying, ready];
		if (!view || !playable) return;
		const timer = setTimeout(() => {
			const what = alone ? view.play(alone) : chain.steps.length ? view.playChain(chain) : view.play('idle');
			what.then(
				() => {
					if (!alone) seconds = chain.steps.length ? view.duration : 0;
				},
				(e) => drawing.fail(`This cannot be played: ${e}`)
			);
		}, 120);
		return () => clearTimeout(timer);
	});

	async function add(clip: string) {
		drawing.error = null;
		try {
			if (layer === 'top' && strip.current) strip.current.over = clip;
			else strip.add(clip, (await cell?.durationOf(clip)) ?? 0);
			trying = null;
		} catch (e) {
			drawing.fail(`This animation cannot be played: ${e}`);
		}
	}

	const encoder: ClipEncoder = {
		frames: async (png, seconds) => void (await answer(commands.clipFrames(png, seconds))),
		encode: (format, quality) => answer(commands.clipEncode(format as Exclude<ClipFormat, 'avif' | 'webm' | 'mp4'>, quality)),
		avif: (video) => answer(commands.clipAvif(video))
	};

	/** What is being made, in words. */
	let making = $state<string | null>(null);
	let stop = false;
	let made = $state.raw<{ clip: Clip; path: string; url: string; limit?: number } | null>(null);
	let copied = $state(false);

	async function make() {
		const view = cell;
		if (!view) return;
		[stop, trying, drawing.error, drawing.notice] = [false, null, null, null];
		making = 'Drawing the clip';
		const { maxBytes, maxFps } = target;
		try {
			await view.playChain(strip.chain);
			const clip = await makeClip(view, { format, size, maxBytes, maxFps, background, outline }, encoder, {
				stopped: () => stop,
				ontry: ({ fps }, tried) => (making = tried === 1 ? 'Drawing the clip' : `Try ${tried}, now with ${fps} frames a second`)
			});
			const path = await answer(commands.clipSave(clipName(strip.blocks[0].clip), FORMATS[format].extension, toBase64(clip.bytes)));
			forget();
			const url = URL.createObjectURL(new Blob([clip.bytes], { type: FORMATS[format].type }));
			made = { clip, path, url, limit: maxBytes };
		} catch (e) {
			if (e !== STOPPED) drawing.fail(e);
		} finally {
			making = null;
			const box = view.canvas.parentElement;
			if (cell && box) {
				view.resize(box.clientWidth, box.clientHeight);
				view.hold(null);
			}
		}
	}

	function forget() {
		if (made) URL.revokeObjectURL(made.url);
		made = null;
		copied = false;
	}

	const tooLong = $derived(target.maxSeconds !== undefined && seconds > target.maxSeconds + 0.05);
	const facts = $derived([
		{ label: 'Format', value: FORMATS[format].label },
		{ label: 'Picture', value: `${size} x ${size} pixels` },
		...(target.maxBytes ? [{ label: 'At most', value: bytesText(target.maxBytes) }] : []),
		...(target.maxSeconds ? [{ label: 'Up to', value: `${target.maxSeconds} seconds` }] : [])
	]);

	onMount(() => {
		drawing.busy = true;
		figure.load().then(
			() => {
				body = figure.body;
				figure.loadClips().catch((e) => drawing.fail(e));
				return show(false);
			},
			(e) => {
				drawing.busy = false;
				drawing.fail(e);
			}
		);
		let frame = requestAnimationFrame(function follow() {
			time = cell && !trying ? cell.time : 0;
			frame = requestAnimationFrame(follow);
		});
		return () => {
			stop = true;
			cancelAnimationFrame(frame);
			forget();
		};
	});
</script>

<Workbench id="clips" title="Export" {drawing}>
	{#snippet lists()}
		<Column width="w-80">
			{#snippet head()}
				<div class="grid gap-2" inert={!!making}>
					<FigurePicker onchange={changed} />
					<p class="text-xs text-muted-foreground">It wears what it has on <a class="underline" href="/figure">the Figure page</a>.</p>
					<Segmented
						options={[
							{ value: 'next', label: 'Add to the clip' },
							{ value: 'top', label: 'On top of the block' }
						]}
						value={strip.current ? layer : 'next'}
						disabled={!strip.current}
						onchange={(v) => (layer = v as typeof layer)}
					/>
				</div>
			{/snippet}
			{#if figure.clips.length}
				<div class="contents" inert={!!making}>
					<MotionList clips={figure.clips} playing={trying} onplay={(clip) => (trying = clip)} onadd={ready ? add : undefined} />
				</div>
			{:else}
				<p class="p-3 text-muted-foreground">Loading the animations…</p>
			{/if}
		</Column>
	{/snippet}

	{#snippet view()}
		<div class="grid h-full place-items-center" style="container-type: size">
			<div
				class="square relative overflow-hidden outline-2 outline-offset-2 outline-muted-foreground outline-dashed {background ? '' : 'checkers'}"
				style:background-color={background}
			>
				<div class="h-full {outline ? 'edge' : ''}" style:--edge="{outlineWidth(1) * 80}cqmin" inert={!!making}>
					<Viewport source={tauriSource()} bind:cell axisLock="turn" busy={drawing.busy} />
				</div>
			</div>
		</div>
		{#if making || trying}
			<div class="absolute top-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-3 rounded-md border bg-card/90 px-3 py-2 text-sm">
				{#if making}
					<span role="status">{making}…</span>
					<Button variant="outline" onclick={() => (stop = true)}>Stop</Button>
				{:else if trying}
					<span class="min-w-0 break-words select-text">{clipName(trying)}</span>
					<Button disabled={!ready} onclick={() => add(trying!)}>{layer === 'top' && strip.current ? 'Put on top' : 'Add'}</Button>
					<Button variant="outline" onclick={() => (trying = null)}>Back to the clip</Button>
				{/if}
			</div>
		{/if}
	{/snippet}

	{#snippet below()}
		<StripView {seconds} {time} disabled={!!making} />
	{/snippet}

	{#snippet pane()}
		<div class="grid gap-5" inert={!!making}>
			<Section title="For">
				<Select
					label="For"
					options={TARGETS.map((t) => ({ value: t.id, label: t.label }))}
					value={target.id}
					onchange={(v) => (targetId.value = v)}
				/>
				{#if target.note}<p class="text-xs text-muted-foreground">{target.note}</p>{/if}
				{#if target.formats.length > 1}
					<Select
						label="Format"
						options={target.formats.map((f) => ({ value: f, label: FORMATS[f].label }))}
						value={format}
						onchange={(v) => (formatPick.value = v)}
					/>
				{/if}
				<p class="text-xs text-muted-foreground">{FORMATS[format].note}</p>
				{#if target.sizes.length > 1}
					<Segmented
						options={target.sizes.map((s) => ({ value: String(s), label: `${s} px` }))}
						value={String(size)}
						onchange={(v) => (sizePick.value = v)}
					/>
				{/if}
				<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
					{#each facts as f (f.label)}
						<dt class="text-muted-foreground">{f.label}</dt>
						<dd class="tabular-nums">{f.value}</dd>
					{/each}
				</dl>
				{#if tooLong}
					<p class="text-destructive">
						{target.label}: {target.maxSeconds} seconds at most, and the clip has {seconds.toFixed(1)}. Shorten or remove a block.
					</p>
				{/if}
			</Section>

			<Section title="Background">
				<Select
					label="Background"
					options={[
						{ value: '', label: 'See-through' },
						{ value: COLOUR, label: 'One colour' },
						...STAGES.map((s) => ({ value: s.name, label: s.name }))
					]}
					value={behind.value}
					onchange={(v) => (behind.value = v)}
				/>
				{#if behind.value === COLOUR}
					<label class="flex items-center justify-between gap-3">
						Colour <input type="color" class="h-8 w-16" bind:value={colour.value} />
					</label>
				{:else if !behind.value && !FORMATS[format].seeThrough}
					<p class="text-xs text-muted-foreground">{FORMATS[format].label} cannot be see-through, so it gets a white background.</p>
				{/if}
				<Check bind:checked={outlined.value} disabled={onStage}>White edge like a sticker</Check>
			</Section>

			<Section title="View">
				<p class="text-xs text-muted-foreground">{VIEW_HINT}.</p>
				{#if figure.who === 'character'}<Check bind:checked={looksAtMe.value}>Looks at the viewer</Check>{/if}
			</Section>

			<Button disabled={!ready || !strip.blocks.length || !seconds} onclick={make}>Export</Button>
		</div>

		{#if made}
			{@const { clip, limit } = made}
			<Section title="Finished">
				{#if !FORMATS[clip.format].shows}
					<p class="text-muted-foreground">The lab cannot show {FORMATS[clip.format].label}.</p>
				{:else if FORMATS[clip.format].type.startsWith('video')}
					<!-- svelte-ignore a11y_media_has_caption -->
					<video src={made.url} class="checkers w-48 rounded-md border" autoplay loop muted></video>
				{:else}
					<img src={made.url} alt="The finished clip" class="checkers w-48 rounded-md border" />
				{/if}
				<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
					<dt class="text-muted-foreground">Size</dt>
					<dd class="tabular-nums {clip.fits ? '' : 'text-destructive'}">{bytesText(clip.bytes.length)}</dd>
					<dt class="text-muted-foreground">Frames</dt>
					<dd class="tabular-nums">{clip.frames}, {clip.fps} a second</dd>
					<dt class="text-muted-foreground">File</dt>
					<dd class="text-xs leading-5 break-all select-text">{made.path}</dd>
				</dl>
				{#if !clip.fits}
					<p class="text-destructive">
						It does not get smaller than this, and {bytesText(limit ?? 0)} are allowed. A shorter clip helps most.
					</p>
				{/if}
				<div class="flex flex-wrap gap-2">
					<Button
						onclick={() =>
							answer(commands.clipCopy(made!.path)).then(
								() => (copied = true),
								(e) => drawing.fail(e)
							)}>{copied ? 'Copied, paste it into a chat' : 'Copy the file'}</Button
					>
					<Button variant="outline" onclick={() => answer(commands.clipShow(made!.path)).catch((e) => drawing.fail(e))}>Show in folder</Button>
				</div>
			</Section>
		{/if}
	{/snippet}
</Workbench>

<style>
	.square {
		width: min(100cqw - 8px, 100cqh - 8px);
		aspect-ratio: 1;
	}
	.checkers {
		background: repeating-conic-gradient(#7f8790 0 25%, #969ea7 0 50%) 0 0 / 24px 24px;
	}
	.edge {
		filter: drop-shadow(var(--edge) 0 0 #fff) drop-shadow(calc(-1 * var(--edge)) 0 0 #fff) drop-shadow(0 var(--edge) 0 #fff)
			drop-shadow(0 calc(-1 * var(--edge)) 0 #fff);
	}
</style>
