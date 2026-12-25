<script lang="ts">
	/** How the mouse turns a cell. */
	import { Segmented } from '@veelume/ui';
	import { AXIS_LOCKS, VIEW_HINT, type AxisLock } from '@veelume/sc-render';
	import Section from './Section.svelte';
	let { lock = $bindable() }: { lock: AxisLock } = $props();
</script>

<Section title="View">
	<p class="text-xs text-muted-foreground">{VIEW_HINT}.</p>
	<Segmented options={AXIS_LOCKS.map((l) => ({ value: l.value, label: l.label }))} value={lock} onchange={(v) => (lock = v as AxisLock)} />
</Section>
