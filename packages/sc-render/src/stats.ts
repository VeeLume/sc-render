import type { WebGLRenderer } from 'three';

/** What one frame costs and what its view holds. */
export interface FrameStats {
	/** Over every pass of the frame; `renderer.info` keeps only the last. */
	draws: number;
	triangles: number;
	geometries: number;
	textures: number;
	programs: number;
	exposure: number;
}

/** Draw a frame and count it. */
export function frameStats(renderer: WebGLRenderer, render: () => void): FrameStats {
	const { info } = renderer;
	info.autoReset = false;
	info.reset();
	render();
	info.autoReset = true;
	return {
		draws: info.render.calls,
		triangles: info.render.triangles,
		geometries: info.memory.geometries,
		textures: info.memory.textures,
		programs: info.programs?.length ?? 0,
		exposure: renderer.toneMappingExposure
	};
}
