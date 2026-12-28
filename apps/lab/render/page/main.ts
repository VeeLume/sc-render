// What `render.mjs` calls: the lab's pictures and clips without the lab.
// `@veelume/sc-render` is the package of the working tree or of a commit.
import * as THREE from 'three';
import * as sc from '@veelume/sc-render';
import { Artist, nameOf } from '../../src/lib/checks/draw';
import { diff, sheet, stack } from '../../src/lib/checks/pictures';
import { SPHERES, madeUp } from '../../src/lib/checks/spheres';
import type { ClipEncoder } from '../../src/lib/clips/make';
import { command, described, source } from './source';

const artist = new Artist({
	command,
	poses: (body) => described('pose_index', { body }),
	source: new URLSearchParams(location.search).has('spheres') ? madeUp : source,
	canvas() {
		const c = document.createElement('canvas');
		document.body.replaceChildren(c);
		return c;
	}
});

const encoder: ClipEncoder = {
	frames: (png, seconds) => command('clip_frames', { png, seconds }),
	encode: (format, quality) => command('clip_encode', { format, quality }),
	avif: (video) => command('clip_avif', { video })
};

/** The graphics card and browser in use. */
function graphics(): string {
	const gl = document.createElement('canvas').getContext('webgl2');
	const info = gl?.getExtension('WEBGL_debug_renderer_info');
	const card = gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'no WebGL 2';
	gl?.getExtension('WEBGL_lose_context')?.loseContext();
	return `${card}\n${navigator.userAgent.match(/(Edg|Chrome)\/[\d.]+$/)?.[0] ?? navigator.userAgent}`;
}

const lab = {
	shot: artist.shot.bind(artist),
	clip: (k: Parameters<Artist['clip']>[0]) => artist.clip(k, encoder),
	views: artist.views.bind(artist),
	find: artist.find.bind(artist),
	clothes: artist.clothes.bind(artist),
	poses: artist.poses.bind(artist),
	nameOf,
	diff,
	sheet,
	stack,
	graphics,
	spheres: SPHERES,
	// For scripts (`render.mjs script`).
	command,
	source,
	three: THREE,
	sc,
	get cell() {
		return artist.cell;
	},
	get ship() {
		return artist.ship;
	}
};
Object.assign(globalThis, { lab });
