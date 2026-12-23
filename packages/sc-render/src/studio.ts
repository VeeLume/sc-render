// The room the inventory's metals reflect.
import * as THREE from 'three';

const DEG = Math.PI / 180;

/**
 * Equirectangular studio for reflections: a dark room, a little brighter
 * above, with one large softbox up and toward the camera. Glossy surfaces
 * show a defined highlight (the white blocks on the game's P6-LR icon) and
 * keep their colour elsewhere. The room stays dark: the game's inventory has
 * no reflection probe, and a grey room laid a grey film over every surface
 * (black parts of the Black Cherry multitool never got below 31/255); an
 * all-bright sky washed mirror-glossy paint out to white. +Y is up and +Z
 * points at the camera (the cell turns it).
 */
export function studioEnvironment(): THREE.DataTexture {
	const w = 128;
	const h = 64;
	const data = new Float32Array(w * h * 4);
	const box = new THREE.Vector3(0, Math.sin(40 * DEG), Math.cos(40 * DEG));
	const dir = new THREE.Vector3();
	for (let y = 0; y < h; y++) {
		// A DataTexture's row 0 is v = 0, which three's equirect lookup puts at -Y.
		const elev = (((y + 0.5) / h) * 180 - 90) * DEG;
		for (let x = 0; x < w; x++) {
			const az = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
			dir.set(Math.cos(elev) * Math.cos(az), Math.sin(elev), Math.cos(elev) * Math.sin(az));
			const room = 0.02 + 0.08 * THREE.MathUtils.smoothstep(elev / DEG, -30, 60);
			const angle = dir.angleTo(box) / DEG;
			const softbox = 2 * (1 - THREE.MathUtils.smoothstep(angle, 22, 32));
			const v = room + softbox;
			data.set([v, v, v, 1], (y * w + x) * 4);
		}
	}
	const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
	tex.mapping = THREE.EquirectangularReflectionMapping;
	tex.needsUpdate = true;
	return tex;
}
