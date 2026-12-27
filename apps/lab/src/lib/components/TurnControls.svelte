<script lang="ts">
	/** How the mouse turns a cell. */
	import { Section, Segmented } from '@veelume/ui';
	import { AXIS_LOCKS, VIEW_HINT, type AxisLock } from '@veelume/sc-render';
	let { lock = $bindable() }: { lock: AxisLock } = $props();
</script>

<Section title="View" note="{VIEW_HINT}.">
	<Segmented
		label="Turns"
		options={AXIS_LOCKS.map((l) => ({ value: l.value, label: l.label }))}
		value={lock}
		onchange={(v) => (lock = v as AxisLock)}
	/>
</Section>
