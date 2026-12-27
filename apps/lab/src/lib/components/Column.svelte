<script lang="ts">
	/** A list beside the view: a head and a foot that stay, and what scrolls between them. */
	import type { Snippet } from 'svelte';
	let {
		label,
		width = 'w-64',
		head,
		children,
		foot
	}: {
		/** What is in it, for a reader who goes from area to area. */
		label: string;
		width?: string;
		head?: Snippet;
		children: Snippet;
		foot?: Snippet;
	} = $props();
</script>

<section
	data-region
	aria-label={label}
	class="flex min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-sm {width}"
>
	{#if head}<div class="grid shrink-0 gap-2 border-b border-border px-(--pad) py-(--gap)">{@render head()}</div>{/if}
	{@render children()}
	{#if foot}<div class="mt-auto grid shrink-0 gap-2 border-t border-border px-(--pad) py-(--gap)">{@render foot()}</div>{/if}
</section>
