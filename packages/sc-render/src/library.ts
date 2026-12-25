// What the renderer reads, and the caches in front of it. The host supplies a
// `RenderSource` (the Tauri plugin's is `tauriSource` in `./tauri`); a
// `Library` turns its answers into three.js objects once and shares them
// between every cell drawing from the same source.
import * as THREE from 'three';
import type { BoneInfo, ContainerScene, HoloInfo, HoloRequest, MaterialInfo, ModelInfo, MotionStep, ScenePart, SurroundingsRef } from './types';

/** Decoded pixels: RGBA8 levels, largest first, each half the one before. */
export interface TextureData {
	width: number;
	height: number;
	/** The engine reads the texture as sRGB. */
	srgb: boolean;
	/** How many of the file's largest levels are left out. */
	skipped: number;
	levels: Uint8Array[];
}

/** An animation played on a skeleton: every bone at every frame. */
export interface MotionData {
	/** Frames per second. */
	fps: number;
	frames: number;
	/** Bones per frame, in the order `RenderSource.skeleton` lists them. */
	bones: number;
	/** Position and rotation (x, y, z, w) in model space, bone after bone, frame after frame. */
	data: Float32Array;
}

/** A 3D texture, RGBA8, `width` x `height` x `depth`. */
export interface VolumeData {
	width: number;
	height: number;
	depth: number;
	data: Uint8Array;
}

/**
 * How a texture is decoded: `color` as stored; `normal` with Z rebuilt;
 * `gloss` a `ddna` map's gloss in R, G and B; `normal_gloss` normal X, Y in
 * R, G and gloss in B.
 */
export type DecodeKind = 'color' | 'normal' | 'gloss' | 'normal_gloss';

/**
 * Where game assets come from, by p4k path. Failures reject; the renderer
 * logs them and draws what it has.
 */
export interface RenderSource {
	/**
	 * The same source reading another install, named by `ShipScene.install`.
	 * Left out by a source with only one.
	 */
	at?(install: string): RenderSource;
	/**
	 * A geometry file packed for upload (layout: `ModelInfo`), at one of the
	 * game's detail levels: 0, the default, is the full mesh, and a file
	 * without the level asked gives its nearest finer one (`ModelInfo.level`).
	 */
	model(path: string, options?: { level?: number }): Promise<{ info: ModelInfo; buffer: ArrayBuffer }>;
	/** A `.mtl` file (extension optional). */
	material(path: string): Promise<MaterialInfo>;
	/** A `.chr` or `.skin`'s bones, model space. */
	skeleton(path: string): Promise<BoneInfo[]>;
	/**
	 * A skeleton's bones at the first frame of an animation (`SceneItem.clip`).
	 * A source without it gives characters a simpler standing pose.
	 */
	pose?(skeleton: string, clip: string): Promise<BoneInfo[]>;
	/**
	 * A whole animation (`SceneItem.motions`) on a skeleton, with `over` laid
	 * on top for the upper body, or the poses of `SceneItem.look`, one per
	 * frame. Characters stand still and look ahead on a source without it.
	 */
	motion?(skeleton: string, clip: string, over?: string | null): Promise<MotionData>;
	/**
	 * Animations one after the other, each fading into the next, and with
	 * `looped` the last into the first. `Cell.playChain` needs it.
	 */
	chain?(skeleton: string, steps: MotionStep[], looped: boolean): Promise<MotionData>;
	/**
	 * Whether the window is showing, for a host whose page is not told when it
	 * is minimised or hidden. Asked once a second while something moves.
	 */
	shown?(): Promise<boolean>;
	/** A texture, its largest level no wider or taller than `max`. */
	texture(path: string, kind: DecodeKind, max: number): Promise<TextureData>;
	/** The LayerBlend hue-shift lookup table (8 x 8 x 16). */
	hueLut(): Promise<VolumeData>;
	/**
	 * A scene's hologram, built in one go (layout: `HoloInfo`): at the
	 * request's detail level, or just some geometries at another level.
	 * `release`, when given, is to be called once the buffer is no longer
	 * read; reading it afterwards throws.
	 */
	holo(root: ScenePart, request?: Partial<HoloRequest>): Promise<{ info: HoloInfo; buffer: ArrayBuffer; release?: () => void }>;
	/** What an object container (`.socpak`) places: models and lamps. Stages made from one need it. */
	container?(path: string): Promise<ContainerScene>;
	/**
	 * A location's panorama: equirectangular, linear half-float RGBA, bottom
	 * row first. Left out by a source that offers no locations.
	 */
	surroundings?(ref: SurroundingsRef): Promise<{ width: number; height: number; data: Uint16Array }>;
}

/**
 * How a texture is loaded. `color` maps are sampled as sRGB or linear as
 * their own engine flag says (`TextureData.srgb`): most diffuse maps and
 * blend maps are sRGB, HueAoLum maps and about one diffuse map in six are
 * not. The average colour stored in the file's header agrees with the flag.
 */
export type TextureKind = DecodeKind;

/** Animations to play one after the other (`Cell.playChain`). */
export interface MotionChain {
	steps: MotionStep[];
	/** The last goes over into the first, so the whole goes round without a jump. */
	looped: boolean;
}

const libraries = new WeakMap<RenderSource, Library>();

/** Models and textures read side by side. */
const AT_ONCE = 8;

/** A source's assets, loaded once. */
export class Library {
	private readonly materials = new Map<string, Promise<MaterialInfo | null>>();
	private latestMotion: { key: string; data: Promise<MotionData | null> } | null = null;
	private readonly skeletons = new Map<string, Promise<BoneInfo[]>>();
	private readonly looks = new Map<string, Promise<MotionData | null>>();
	private readonly textures = new Map<string, Promise<THREE.DataTexture | null>>();
	private lut: Promise<THREE.Data3DTexture | null> | undefined;
	private busy = 0;
	private readonly waiting: (() => void)[] = [];

	private constructor(readonly source: RenderSource) {}

	/**
	 * Forget everything loaded and free the textures' GPU memory. For a host
	 * going to the background; a view still drawing re-uploads what it uses
	 * from the data it holds, and later loads read the source again.
	 */
	evict() {
		for (const t of this.textures.values()) void t.then((tex) => tex?.dispose());
		void this.lut?.then((tex) => tex?.dispose());
		this.textures.clear();
		this.materials.clear();
		this.skeletons.clear();
		this.looks.clear();
		this.latestMotion = null;
		this.lut = undefined;
	}

	/** The library of `source`, shared by every cell that draws from it. */
	static of(source: RenderSource): Library {
		let lib = libraries.get(source);
		if (!lib) {
			lib = new Library(source);
			libraries.set(source, lib);
		}
		return lib;
	}

	/**
	 * Read a large file once fewer than `AT_ONCE` are being read: a ship names
	 * hundreds, and each is decoded in memory of its own.
	 */
	private async inTurn<T>(read: () => Promise<T>): Promise<T> {
		if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
		else this.busy++;
		try {
			return await read();
		} finally {
			// The place goes to the next in line.
			const next = this.waiting.shift();
			if (next) next();
			else this.busy--;
		}
	}

	/** Not cached: buffers are large, and a cell keeps what it built from them. */
	model(path: string, options?: { level?: number }): Promise<{ info: ModelInfo; buffer: ArrayBuffer }> {
		return this.inTurn(() => this.source.model(path, options));
	}

	/** `null` when the file is missing or unreadable. */
	material(path: string): Promise<MaterialInfo | null> {
		return cached(this.materials, path.toLowerCase(), () =>
			this.source.material(path).catch((e) => {
				console.warn('material', path, e);
				return null;
			})
		);
	}

	/** What an object container places; `null` when it cannot be read, or the source reads none. */
	async container(path: string): Promise<ContainerScene | null> {
		return (await this.source.container?.(path).catch((e: unknown) => console.warn('container', path, e))) ?? null;
	}

	/** Empty when the file is missing or unreadable. */
	skeleton(path: string): Promise<BoneInfo[]> {
		return cached(this.skeletons, path.toLowerCase(), () =>
			this.source.skeleton(path).catch((e) => {
				console.warn('skeleton', path, e);
				return [];
			})
		);
	}

	/** A whole animation; `null` from a source that has none. Only the latest is kept. */
	motion(skeleton: string, clip: string, over: string | null = null): Promise<MotionData | null> {
		return this.latest(`${skeleton}|${clip}|${over}`, () => this.source.motion?.(skeleton, clip, over));
	}

	/** A chain of animations; `null` from a source that has none. */
	chain(skeleton: string, { steps, looped }: MotionChain): Promise<MotionData | null> {
		return this.latest(`${skeleton}|${looped}|${JSON.stringify(steps)}`, () => this.source.chain?.(skeleton, steps, looped));
	}

	private latest(name: string, load: () => Promise<MotionData> | undefined): Promise<MotionData | null> {
		const key = name.toLowerCase();
		if (this.latestMotion?.key !== key) {
			const data = load() ?? Promise.resolve(null);
			this.latestMotion = { key, data };
			data.catch(() => {
				if (this.latestMotion?.data === data) this.latestMotion = null;
			});
		}
		return this.latestMotion.data;
	}

	/** The poses a character turns its head with (`SceneItem.look`), one per frame; `null` if missing. */
	lookPoses(skeleton: string, path: string): Promise<MotionData | null> {
		return cached(this.looks, `${skeleton}|${path}`.toLowerCase(), () =>
			(this.source.motion?.(skeleton, path) ?? Promise.resolve(null)).catch((e) => {
				console.warn('look poses', path, e);
				return null;
			})
		);
	}

	/** A decoded texture with its stored mip chain; `null` if missing. It repeats unless `clamped`. */
	texture(path: string, kind: TextureKind, max = 1024, clamped = false): Promise<THREE.DataTexture | null> {
		return cached(this.textures, `${kind}|${max}|${clamped}|${path.toLowerCase()}`, () =>
			this.inTurn(() => this.source.texture(path, kind, max))
				.then((t) => {
					// The file's own mips (they carry the engine's gloss filtering).
					const mipmaps = t.levels.map((data, i) => ({
						data,
						width: Math.max(1, t.width >> i),
						height: Math.max(1, t.height >> i)
					}));
					const tex = new THREE.DataTexture(mipmaps[0].data, t.width, t.height, THREE.RGBAFormat);
					tex.mipmaps = mipmaps as unknown as THREE.DataTexture['mipmaps'];
					tex.wrapS = tex.wrapT = clamped ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
					tex.magFilter = THREE.LinearFilter;
					tex.minFilter = THREE.LinearMipmapLinearFilter;
					tex.generateMipmaps = false;
					tex.anisotropy = 8;
					tex.userData.skipped = t.skipped;
					tex.colorSpace = t.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
					tex.needsUpdate = true;
					return tex;
				})
				.catch((e) => {
					console.warn('texture', path, e);
					return null;
				})
		);
	}

	/** The LayerBlend hue-shift LUT as a linear, clamped 3D texture; `null` if missing. */
	hueLut(): Promise<THREE.Data3DTexture | null> {
		this.lut ??= this.source
			.hueLut()
			.then((v) => {
				const tex = new THREE.Data3DTexture(v.data, v.width, v.height, v.depth);
				tex.format = THREE.RGBAFormat;
				tex.minFilter = tex.magFilter = THREE.LinearFilter;
				tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
				tex.unpackAlignment = 1;
				tex.needsUpdate = true;
				return tex;
			})
			.catch((e) => {
				console.warn('hue lut', e);
				return null;
			});
		return this.lut;
	}
}

function cached<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
	let hit = map.get(key);
	if (!hit) {
		hit = load();
		map.set(key, hit);
	}
	return hit;
}
