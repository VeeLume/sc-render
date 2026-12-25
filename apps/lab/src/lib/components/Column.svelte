<script lang="ts">
	/** A list beside the view: a head and a foot that stay, and what scrolls between them. */
	import type { Snippet } from 'svelte';
	let { width = 'w-64', head, children, foot }: { width?: string; head?: Snippet; children: Snippet; foot?: Snippet } = $props();
</script>

<section class="flex min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border bg-card text-sm {width}">
	{#if head}<div class="grid shrink-0 gap-2 border-b p-3">{@render head()}</div>{/if}
	{@render children()}
	{#if foot}<div class="mt-auto grid shrink-0 gap-2 border-t p-3">{@render foot()}</div>{/if}
</section>
