<script lang="ts">
	/** One group of settings in a page's pane. */
	import type { Snippet } from 'svelte';
	let { title, children }: { title: string; children: Snippet } = $props();
</script>

<section class="grid shrink-0 gap-3">
	<h3 class="font-medium">{title}</h3>
	{@render children()}
</section>
