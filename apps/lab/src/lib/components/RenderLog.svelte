<script lang="ts">
	/** The render log: takes what height is left in the pane and scrolls by itself, both ways, as paths are long. */
	import { Section } from '@veelume/ui';
	let { lines }: { lines: string[] } = $props();
</script>

<Section title="Render log" class="flex min-h-48 flex-1 flex-col *:last:flex *:last:flex-1">
	<!-- As high as its box and never higher, so the pane does not grow with the log. -->
	<pre
		class="min-w-0 flex-1 overflow-auto rounded-md border border-border bg-sunk p-2 text-xs whitespace-pre text-muted-foreground
		       select-text [contain:size]">{lines.join('\n')}</pre>
</Section>
