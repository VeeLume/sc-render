<script lang="ts">
	/** What the character has on in the game, as a tree: a part switched off is not drawn, nor what hangs on it. */
	import { ChevronDown, ChevronRight } from 'lucide-svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import type { InventoryNode } from '$lib/bindings';

	let { root, hidden, onchange }: { root: InventoryNode; hidden: SvelteSet<string>; onchange: () => void } = $props();

	/** Collapsed branches, by GEID. */
	const collapsed = new SvelteSet<string>();
	const flip = (set: SvelteSet<string>, id: string) => (set.has(id) ? set.delete(id) : set.add(id));
</script>

{#snippet node(n: InventoryNode, depth: number, above: boolean)}
	{@const off = above || hidden.has(n.geid)}
	<li>
		<div class="flex items-center gap-1.5 py-0.5" style="padding-left: {depth * 14}px">
			{#if n.attached.length}
				<button
					type="button"
					class="w-4 text-muted-foreground hover:text-foreground"
					aria-label="{collapsed.has(n.geid) ? 'Expand' : 'Collapse'} {n.label}"
					onclick={() => flip(collapsed, n.geid)}
				>
					{#if collapsed.has(n.geid)}<ChevronRight class="size-4" />{:else}<ChevronDown class="size-4" />{/if}
				</button>
			{:else}
				<span class="w-4"></span>
			{/if}
			<label class="flex min-w-0 items-center gap-1.5">
				<input
					type="checkbox"
					checked={!hidden.has(n.geid)}
					disabled={!depth || !n.guid || above}
					onchange={() => {
						flip(hidden, n.geid);
						onchange();
					}}
				/>
				<span class="truncate {off || !n.guid ? 'text-muted-foreground' : ''}" title={n.guid ? n.record : 'Not drawn: it has no shape'}>
					{n.label}
				</span>
			</label>
			{#if n.port}<span class="truncate text-xs text-muted-foreground">{n.port}</span>{/if}
		</div>
		{#if n.attached.length && !collapsed.has(n.geid)}
			<ul>
				{#each n.attached as c (c.geid)}{@render node(c, depth + 1, off)}{/each}
			</ul>
		{/if}
	</li>
{/snippet}

<ul>{@render node(root, 0, false)}</ul>
