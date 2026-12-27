<script lang="ts">
	/**
	 * What every page of the lab is laid out by: lists at the left, the view
	 * with what it has to say at its foot, and at the right a pane of settings
	 * that ends in the render log.
	 */
	import type { Snippet } from 'svelte';
	import { Notice, Surface } from '@veelume/ui';
	import type { Drawing } from '$lib/drawing.svelte';
	import { storedFlag, storedWidth } from '$lib/stored.svelte';
	import RenderLog from './RenderLog.svelte';

	let {
		id,
		title,
		drawing,
		padded = true,
		lists,
		view,
		below,
		pane
	}: {
		/** Under which the pane's width and whether it is open are remembered. */
		id: string;
		/** Of the pane. */
		title: string;
		drawing: Drawing;
		/** `false` where the page around it has its own margins. */
		padded?: boolean;
		lists?: Snippet;
		view: Snippet;
		/** Under the view. */
		below?: Snippet;
		/** `Section`s, which bring their own inset. */
		pane: Snippet;
	} = $props();

	// The page's own, for as long as it is up.
	// svelte-ignore state_referenced_locally
	const [paneOpen, paneWidth] = [storedFlag(`${id}.pane.open`, true), storedWidth(`${id}.pane.width`)];
	const message = $derived(drawing.error ?? drawing.notice);
</script>

<Surface.Supporting
	{title}
	flush
	open={paneOpen.value}
	onopen={(next) => (paneOpen.value = next)}
	width={paneWidth.value}
	onresize={(next) => (paneWidth.value = next)}
>
	{#snippet main()}
		<div class="flex h-full min-h-0 gap-3 {padded ? 'p-3' : ''}">
			{@render lists?.()}
			<div class="flex min-w-0 flex-1 flex-col gap-3">
				<div class="relative min-h-0 flex-1">
					{@render view()}
					{#if message}
						<div class="pointer-events-none absolute inset-x-3 bottom-3 rounded-md bg-card">
							<Notice tone={drawing.error ? 'destructive' : 'info'} class="whitespace-pre-line">{message}</Notice>
						</div>
					{/if}
				</div>
				{@render below?.()}
			</div>
		</div>
	{/snippet}
	{#snippet pane()}
		<div class="flex min-h-full min-w-0 flex-col text-sm">
			{@render pane()}
			<RenderLog lines={drawing.log} />
		</div>
	{/snippet}
</Surface.Supporting>
