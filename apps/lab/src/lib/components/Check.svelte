<script lang="ts">
	/** A switch with its label, the whole line to click. */
	import type { Snippet } from 'svelte';
	import { Switch } from '@veelume/ui';
	let {
		checked = $bindable(),
		disabled = false,
		onchange,
		children
	}: { checked: boolean; disabled?: boolean; onchange?: (next: boolean) => void; children: Snippet } = $props();
	const id = $props.id();
</script>

<div class="flex items-center justify-between gap-3">
	<label for={id} class={disabled ? 'text-muted-foreground' : ''}>{@render children()}</label>
	<Switch
		{id}
		{checked}
		{disabled}
		onchange={(next) => {
			checked = next;
			onchange?.(next);
		}}
	/>
</div>
