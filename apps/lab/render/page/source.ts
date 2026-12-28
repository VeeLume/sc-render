// The renderer's source and the lab's catalog, as `lab-serve` gives them out.
import type { RenderSource } from '@veelume/sc-render';
import { byteSource } from '../../../../packages/sc-render/src/decode';

/** `/<token>/`, which the page was loaded under. */
const base = location.pathname.replace(/page\/.*$/, '');

async function answer(path: string, init?: RequestInit): Promise<Response> {
	const r = await fetch(base + path, init);
	if (!r.ok) throw new Error(`${path.split('?')[0]}: ${await r.text()}`);
	return r;
}

/** One of the lab's commands, by its name there. */
export async function command<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
	const r = await answer(`command/${name}`, { method: 'POST', body: JSON.stringify(args) });
	return r.json();
}

/** What describes its bytes and says where to fetch them. */
export async function described<Info>(name: string, args: Record<string, unknown>): Promise<{ info: Info; buffer: ArrayBuffer }> {
	const { info, id } = await command<{ info: Info; id: number }>(name, args);
	return { info, buffer: await (await answer(`buffer/${id}`)).arrayBuffer() };
}

export const source: RenderSource = {
	model: (path, options) => described('load_model', { path, level: options?.level ?? 0 }),
	holo: (root, request) => described('load_holo', { root, request }),
	material: (path) => command('load_material', { path }),
	container: (path) => command('load_container', { path }),
	skeleton: (path) => command('load_skeleton', { path }),
	pose: (skeleton, clip) => command('load_pose', { skeleton, clip }),
	...byteSource(async (route, params) => {
		const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
		return (await answer(`bytes/${route}?${query.join('&')}`)).arrayBuffer();
	})
};
