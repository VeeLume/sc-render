<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { Shell, setKitContext } from '@veelume/ui';
	import { Settings } from 'lucide-svelte';
	import { nav } from '$lib/nav.svelte';
	import { appearance } from '$lib/stores/appearance.svelte';

	let { children } = $props();

	// The kit's only channel into app state: English text, numbers and dates
	// as the system formats them.
	setKitContext({
		messageLocale: () => 'en',
		formattingLocale: () => (typeof navigator !== 'undefined' ? navigator.language : 'en')
	});

	onMount(() => appearance.init());
</script>

<!-- A desktop lab tool: rail only, no bottom bar. -->
<Shell.Root groups={nav.groups}>
	<Shell.Rail>
		{#snippet footer()}
			<Shell.SettingsFooter icon={Settings} />
		{/snippet}
	</Shell.Rail>
	<Shell.Content>
		{@render children()}
	</Shell.Content>
</Shell.Root>
