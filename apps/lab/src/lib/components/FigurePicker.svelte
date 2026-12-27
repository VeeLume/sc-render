<script lang="ts">
	/** Who stands there: a shop mannequin or the player's character, its body and its face. */
	import { Field, Segmented, Select, getKitContext } from '@veelume/ui';
	import type { Body } from '$lib/bindings';
	import { NO_LOOK, figure } from '$lib/figure.svelte';

	let { onchange }: { onchange: () => void } = $props();
	const kit = getKitContext();
</script>

<div class="grid gap-2">
	<Segmented
		label="Who"
		options={[
			{ value: 'mannequin', label: 'Mannequin' },
			{ value: 'character', label: 'Character' }
		]}
		value={figure.who}
		disabled={!figure.character}
		onchange={(v) => {
			figure.who = v as typeof figure.who;
			onchange();
		}}
	/>
	{#if figure.characterError}
		<p class="text-xs wrap-break-word text-muted-foreground">No character to dress: {figure.characterError}</p>
	{/if}
	<Segmented
		label="Body"
		options={[
			{ value: 'Female', label: 'Female' },
			{ value: 'Male', label: 'Male' }
		]}
		value={figure.body}
		onchange={(v) => {
			figure.body = v as Body;
			onchange();
		}}
	/>
	{#if figure.who === 'character'}
		<Field label="Face and hair">
			<Select
				options={[
					...figure.saved.map((f) => ({ value: f.name, label: f.name, detail: kit.format.date(f.modified * 1000) })),
					{ value: NO_LOOK, label: 'As the files have them' }
				]}
				value={figure.look}
				onchange={(v) => {
					figure.look = v;
					onchange();
				}}
			/>
		</Field>
	{/if}
</div>
