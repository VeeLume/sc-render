// The Starlume inventory dump as the renderer takes it.
import type { ChildSpec, InventoryNode } from './bindings';

/** What hangs on an item, for `item_scene` and `try_on`, without the nodes in `hidden` (by GEID). */
export function attached(node: InventoryNode, hidden?: ReadonlySet<string>): ChildSpec[] {
	return node.attached.flatMap((c) =>
		c.port && c.guid && !hidden?.has(c.geid) ? [{ port: c.port, guid: c.guid, children: attached(c, hidden) }] : []
	);
}

/** Every node, depth first like the inventory: what is attached before what is inside. */
export function everything(nodes: InventoryNode[]): InventoryNode[] {
	return nodes.flatMap((n) => [n, ...everything(n.attached), ...everything(n.contents)]);
}
