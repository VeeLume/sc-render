// Who stands in the lab and what they wear, for every page that shows a
// figure: dressed on one, they are dressed on the others.
import { SvelteSet } from 'svelte/reactivity';
import type { FaceMotion, Looks, SceneItem } from '@veelume/sc-render';
import { commands, type Body, type CharacterFile, type ChildSpec, type InventoryNode, type ItemSummary } from '$lib/bindings';
import { answer } from './drawing.svelte';
import { faceClipOf, headOf } from './face';
import { attached, everything } from './inventory';
import { slotOf } from './slots';
import { storedChoice, storedText } from './stored.svelte';

/** Instead of a saved character's name (no file is called this): the materials' own colours. */
export const NO_LOOK = '/';

export interface Dressed {
	scene: SceneItem;
	looks?: Looks;
	/** What came off or did not go on, if that is news. */
	notice: string | null;
}

class Figure {
	private readonly storedWho = storedChoice('figure.who', ['mannequin', 'character'] as const);
	private readonly storedBody = storedChoice<Body>('figure.body', ['Female', 'Male']);
	private readonly lookName = storedText('character.look');

	/** Every item that goes in a slot, by GUID. */
	wearables = $state.raw(new Map<string, ItemSummary>());
	/** GUIDs, in the order they were put on: the last one wins. */
	worn = $state<string[]>([]);
	/** The character has on what the inventory dump says, with everything attached to it, instead of `worn`. */
	own = $state(false);
	/** What of that is not drawn, by GEID, with all that hangs on it. */
	readonly hidden = new SvelteSet<string>();
	character = $state.raw<InventoryNode | null>(null);
	/** Why there is no character. */
	characterError = $state<string | null>(null);
	/** Saved characters (`.chf`), newest first: the face, skin and hair to give the figure. */
	saved = $state<CharacterFile[]>([]);
	/** Every animation of the body, once `loadClips` was asked for them. */
	clips = $state.raw<string[]>([]);
	private clipsOf: Body | null = null;
	private loaded: Promise<void> | undefined;
	private readonly looks = new Map<string, Promise<{ looks: Looks; notes: string[] }>>();

	get who() {
		return this.character ? this.storedWho.value : 'mannequin';
	}
	set who(who) {
		this.storedWho.value = who;
	}

	get body() {
		return this.storedBody.value;
	}
	set body(body: Body) {
		this.storedBody.value = body;
	}

	/** The saved character in use: the one picked last, else the newest, as the game does not say which it is. */
	get look(): string {
		if (this.lookName.value === NO_LOOK) return NO_LOOK;
		return (this.saved.find((f) => f.name === this.lookName.value) ?? this.saved[0])?.name ?? NO_LOOK;
	}
	set look(name: string) {
		this.lookName.value = name;
	}

	/** Read the items and the character, once. */
	load(): Promise<void> {
		return (this.loaded ??= this.read().catch((e) => {
			this.loaded = undefined;
			throw e;
		}));
	}

	private async read() {
		const [items, character, files] = await Promise.all([
			answer(commands.listItems()),
			commands.loadCharacter(null),
			commands.listCharacterFiles()
		]);
		this.wearables = new Map(items.filter(slotOf).map((i) => [i.guid, i]));
		if (character.status !== 'ok') this.characterError = character.error;
		else if (!character.data?.guid) this.characterError = 'The inventory dump has no player character.';
		else this.character = character.data;
		if (files.status === 'ok') this.saved = files.data;
	}

	private get actor(): ChildSpec | null {
		const { character } = this;
		return this.who === 'character' && character?.guid ? { port: '', guid: character.guid, children: attached(character) } : null;
	}

	/** What the character has on in the inventory dump, as far as it goes in a slot. */
	ownOutfit(): string[] {
		return this.character ? everything(this.character.attached).flatMap((n) => (n.guid && this.wearables.has(n.guid) ? [n.guid] : [])) : [];
	}

	/**
	 * The figure as set, to show in a cell. What does not fit together is
	 * decided in Rust, and `worn` follows; `added` is the piece just picked.
	 */
	async dress(current: () => boolean, added: string | null = null): Promise<Dressed | null> {
		const { body, actor } = this;
		const name = this.look;
		const { looks, notes } = actor && name !== NO_LOOK ? await this.lookOf(name) : { looks: undefined, notes: [] };
		if (actor && this.own) {
			const scene = await answer(commands.itemScene(actor.guid, attached(this.character!, this.hidden), body));
			return current() ? { scene, looks, notice: notes.join('\n') || null } : null;
		}
		const wanted = this.worn;
		const { scene, left_out } = await answer(commands.tryOn(body, actor, wanted));
		if (!current()) return null;
		this.worn = wanted.filter((g) => !left_out.includes(g));
		return { scene, looks, notice: [...notes, this.said(left_out, added)].filter(Boolean).join('\n') || null };
	}

	private lookOf(name: string) {
		let look = this.looks.get(name);
		if (!look) {
			const file = this.saved.find((f) => f.name === name)!;
			look = answer(commands.characterLook(file.path)).then((l) => ({ looks: new Map(l.parts.map((p) => [p.item, p])), notes: l.notes }));
			look.catch(() => this.looks.delete(name));
			this.looks.set(name, look);
		}
		return look;
	}

	private said(leftOut: string[], added: string | null): string | null {
		const names = (guids: string[]) => new Intl.ListFormat('en').format(guids.map((g) => this.wearables.get(g)?.label ?? g));
		const into = added ? slotOf(this.wearables.get(added)) : undefined;
		if (added && leftOut.includes(added)) {
			return `This figure cannot wear ${names([added])}.${into?.id === 'backpack' ? ' It needs chest armor that takes a backpack.' : ''}`;
		}
		// Swapping a piece for another in its slot needs no word.
		const off = leftOut.filter((g) => !into || slotOf(this.wearables.get(g)) !== into);
		return off.length ? `Taken off: ${names(off)}.` : null;
	}

	/** Every animation the game has for the body, in `clips`. */
	async loadClips() {
		const { body } = this;
		if (this.clipsOf === body) return;
		const clips = await answer(commands.listMotions(body));
		if (body !== this.body) return;
		this.clips = clips;
		this.clipsOf = body;
	}

	/** The face that goes with an animation of the character's, on the head in `scene`; `null` if the game has none. */
	async faceFor(motion: string, scene: SceneItem): Promise<FaceMotion | null> {
		const geometry = this.actor && headOf(scene.root);
		if (!geometry || !motion.endsWith('.caf')) return null;
		await this.loadClips();
		const clip = faceClipOf(motion);
		if (!this.clips.includes(clip)) return null;
		const file = this.saved.find((f) => f.name === this.look)?.path ?? null;
		return answer(commands.faceMotion(geometry, clip, file));
	}

	/** The body's own of an animation of either body, if it has it; the ids of motions suit both. */
	clipFor(clip: string): string | null {
		if (!clip.endsWith('.caf')) return clip;
		const [from, to] = this.body === 'Female' ? ['/male_v7/', '/female_v2/'] : ['/female_v2/', '/male_v7/'];
		const same = clip.replaceAll(from, to);
		return same === clip || this.clips.includes(same) ? same : null;
	}
}

export const figure = new Figure();

/** An animation's file name, or a motion's id with a capital. */
export const clipName = (clip: string) =>
	clip.endsWith('.caf') ? clip.slice(clip.lastIndexOf('/') + 1, -'.caf'.length) : clip[0].toUpperCase() + clip.slice(1);
