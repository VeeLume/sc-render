<script lang="ts">
	/** The render log: takes what height is left in the pane and scrolls by itself, both ways, as paths are long. */
	let { lines }: { lines: string[] } = $props();
</script>

<section class="flex min-h-40 flex-1 flex-col gap-2">
	<h3 class="font-medium">Render log</h3>
	<div class="relative min-h-0 flex-1">
		<pre class="absolute inset-0 overflow-auto rounded-md border bg-muted/30 p-2 text-xs whitespace-pre text-muted-foreground select-text">{lines.join(
				'\n'
			)}</pre>
	</div>
</section>
