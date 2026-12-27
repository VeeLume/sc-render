<script lang="ts">
	/** What the character has on in the game, as a tree: a part switched off is not drawn, nor what hangs on it. */
	import { SvelteSet } from 'svelte/reactivity';
	import { Checkbox, Icon } from '@veelume/ui';
	import type { InventoryNode } from '$lib/bindings';

	let { root, hidden, onchange }: { root: InventoryNode; hidden: SvelteSet<string>; onchange: () => void } = $props();

	/** Collapsed branches, by GEID. */
	const collapsed = new SvelteSet<string>();
	const flip = (set: SvelteSet<string>, id: string) => (set.has(id) ? set.delete(id) : set.add(id));
</script>

{#snippet node(n: InventoryNode, depth: number, above: boolean)}
	{@const open = !collapsed.has(n.geid)}
	<li>
		<div class="flex items-start gap-1 py-1" style="padding-left: {depth * 16}px">
			{#if n.attached.length}
				<button
					type="button"
					class="vk-control grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground hover:text-foreground
					       focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					aria-label="What hangs on {n.label}"
					aria-expanded={open}
					onclick={() => flip(collapsed, n.geid)}><Icon icon={open ? 'expand' : 'open'} /></button
				>
			{:else}
				<span class="w-6 shrink-0"></span>
			{/if}
			<div class="min-w-0 flex-1 pt-0.5" data-tip={n.guid ? n.record : undefined}>
				<Checkbox
					label={n.label}
					hint={n.guid ? (n.port ?? undefined) : 'It has no shape, so it is not drawn.'}
					checked={!hidden.has(n.geid)}
					disabled={!depth || !n.guid || above}
					onchange={() => {
						flip(hidden, n.geid);
						onchange();
					}}
				/>
			</div>
		</div>
		{#if n.attached.length && open}
			<ul>
				{#each n.attached as c (c.geid)}{@render node(c, depth + 1, above || hidden.has(n.geid))}{/each}
			</ul>
		{/if}
	</li>
{/snippet}

<ul>{@render node(root, 0, false)}</ul>
