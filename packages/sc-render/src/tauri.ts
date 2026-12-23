// The Tauri plugin (`tauri-plugin-sc-render`) as a `RenderSource`:
// descriptions over its commands, heavy bytes over its `scr` URI scheme.
import { invoke } from '@tauri-apps/api/core';
import { byteSource } from './decode';
import type { RenderSource } from './library';
import type { BoneInfo, ContainerScene, HoloInfo, HoloRequest, MaterialInfo, ModelInfo, ScenePart } from './types';

const base = navigator.userAgent.includes('Windows') ? 'http://scr.localhost' : 'scr://localhost';

function url(route: string, params: Record<string, string | number> = {}): string {
	const q = Object.entries(params)
		.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
		.join('&');
	return q ? `${base}/${route}?${q}` : `${base}/${route}`;
}

async function fetchBytes(u: string): Promise<ArrayBuffer> {
	const r = await fetch(u);
	if (!r.ok) throw new Error(`${u}: ${await r.text()}`);
	return r.arrayBuffer();
}

interface SharedBufferEvent {
	additionalData?: { scRender?: string };
	getBuffer(): ArrayBuffer;
}
interface WebView2 {
	addEventListener(type: 'sharedbufferreceived', listener: (e: SharedBufferEvent) => void): void;
	releaseBuffer(buffer: ArrayBuffer): void;
}

/** WebView2, where big buffers skip the scheme's per-byte cost. */
const webview = (globalThis as { chrome?: { webview?: WebView2 } }).chrome?.webview;
const arrived = new Map<string, ArrayBuffer>();
const awaited = new Map<string, (buffer: ArrayBuffer) => void>();
webview?.addEventListener('sharedbufferreceived', (e) => {
	const id = e.additionalData?.scRender;
	if (!id) return;
	const buffer = e.getBuffer();
	const resolve = awaited.get(id);
	if (resolve) {
		awaited.delete(id);
		resolve(buffer);
	} else arrived.set(id, buffer);
});

/** The shared buffer posted as `id`, however the event and the reply race. */
function sharedBuffer(id: string): Promise<ArrayBuffer> {
	const buffer = arrived.get(id);
	if (buffer) {
		arrived.delete(id);
		return Promise.resolve(buffer);
	}
	return new Promise((resolve) => awaited.set(id, resolve));
}

const sources = new Map<string | undefined, RenderSource>();

/**
 * The plugin's source; one per install, so every cell drawing from it shares
 * its caches. Without `install`, the primary one; otherwise a path the host
 * passed to `RenderState::assets_at`.
 */
export function tauriSource(install?: string): RenderSource {
	let source = sources.get(install);
	if (source) return source;
	const from: Record<string, string> = install === undefined ? {} : { install };
	source = {
		at: tauriSource,
		async model(path, options) {
			const level = options?.level ?? 0;
			const info = await invoke<ModelInfo>('plugin:sc-render|load_model', { path, level, ...from });
			return { info, buffer: await fetchBytes(url('model', { path: level ? `${path}@${level}` : path, ...from })) };
		},
		material: (path) => invoke<MaterialInfo>('plugin:sc-render|load_material', { path, ...from }),
		container: (path) => invoke<ContainerScene>('plugin:sc-render|load_container', { path, ...from }),
		pose: (skeleton, clip) => invoke<BoneInfo[]>('plugin:sc-render|load_pose', { skeleton, clip, ...from }),
		shown: () => invoke<boolean>('plugin:sc-render|window_shown'),
		skeleton: (path) => invoke<BoneInfo[]>('plugin:sc-render|load_skeleton', { path, ...from }),
		async holo(root: ScenePart, request?: Partial<HoloRequest>) {
			const info = await invoke<HoloInfo>('plugin:sc-render|load_holo', { root, request: request ?? null, shared: !!webview, ...from });
			if (!info.shared) return { info, buffer: await fetchBytes(url('model', { path: info.path })) };
			const buffer = await sharedBuffer(info.path);
			return { info, buffer, release: () => webview!.releaseBuffer(buffer) };
		},
		...byteSource((route, params) => fetchBytes(url(route, { ...params, ...from })))
	};
	sources.set(install, source);
	return source;
}
