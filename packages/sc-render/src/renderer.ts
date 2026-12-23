import * as THREE from 'three';

/** When a material was built into a scene; see `rank`. */
const ranks = new WeakMap<THREE.Material, number>();
let latest = 0;

/**
 * Draw `material` after those ranked before it. three goes by when a material
 * was made, which with files loading side by side is another order every time:
 * where two surfaces lie on each other, another one would win.
 */
export function rank(material: THREE.Material) {
	if (!ranks.has(material)) ranks.set(material, ++latest);
}

type Sorted = Parameters<NonNullable<Parameters<THREE.WebGLRenderer['setOpaqueSort']>[0]>>[0];

function inBuildOrder(a: Sorted, b: Sorted): number {
	return (
		a.groupOrder - b.groupOrder ||
		a.renderOrder - b.renderOrder ||
		(ranks.get(a.material) ?? 0) - (ranks.get(b.material) ?? 0) ||
		a.material.id - b.material.id ||
		a.z - b.z ||
		a.id - b.id
	);
}

/** A view's renderer, and what its shaders failed with since last asked. */
export interface OpenRenderer {
	renderer: THREE.WebGLRenderer;
	shaderErrors(): string[];
}

/** Set up `canvas` the way every view here draws: see-through, smooth-edged, readable afterwards. */
export function openRenderer(canvas: HTMLCanvasElement): OpenRenderer {
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	// Three warns at every draw that counts more textures than a fragment
	// shader may read, but it counts the bones too, which the vertex shader
	// reads. A fragment shader with too many does not link (`onShaderError`).
	const { capabilities } = renderer;
	capabilities.maxTextures += capabilities.maxVertexTextures;
	// A patched material that fails to compile just disappears; its errors go
	// into the render log (once per program, on first use) and the console.
	const errors: string[] = [];
	renderer.debug.onShaderError = (gl, program, vs, fs) => {
		const found: string[] = [];
		const link = gl.getProgramInfoLog(program)?.trim();
		if (link) found.push(`shader error (link): ${link}`);
		for (const [stage, sh] of [['vertex', vs], ['fragment', fs]] as const) {
			const info = gl.getShaderInfoLog(sh)?.trim();
			if (info) found.push(`shader error (${stage}): ${info}`);
		}
		for (const e of found) console.error(e);
		errors.push(...found);
	};
	renderer.setOpaqueSort(inBuildOrder);
	return { renderer, shaderErrors: () => errors.splice(0) };
}
