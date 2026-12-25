<script lang="ts">
	/** Who stands there: a shop mannequin or the player's character, its body and its face. */
	import { Segmented, Select } from '@veelume/ui';
	import type { Body } from '$lib/bindings';
	import { NO_LOOK, figure } from '$lib/figure.svelte';

	let { onchange }: { onchange: () => void } = $props();
	const id = $props.id();
</script>

<div class="grid gap-2">
	<Segmented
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
		<p class="text-xs break-words text-muted-foreground">No character to dress: {figure.characterError}</p>
	{/if}
	<Segmented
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
		<div class="grid gap-1">
			<label for={id} class="text-xs text-muted-foreground">Face and hair</label>
			<Select
				{id}
				options={[
					...figure.saved.map((f) => ({ value: f.name, label: f.name, detail: new Date(f.modified * 1000).toLocaleDateString() })),
					{ value: NO_LOOK, label: 'As the files have them' }
				]}
				value={figure.look}
				onchange={(v) => {
					figure.look = v;
					onchange();
				}}
			/>
		</div>
	{/if}
</div>
