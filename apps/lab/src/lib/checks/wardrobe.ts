// The kinds of clothes and armor, and how each is looked at when worn.
import type { ItemSummary } from '../bindings';
import { fits } from './find';

export interface Slot {
	kind: string;
	/** Metres above the floor, or above `part`, in the middle of the picture, and from its top to its bottom. */
	at: number;
	height: number;
	/** Metres behind the figure's middle. */
	behind?: number;
	/** Degrees the figure is turned. */
	turn?: number;
	/** In the middle instead of the figure. */
	part?: string;
	/** Worn with it, where it has no place without. */
	with?: string[];
}

export const SLOTS: Record<string, Slot> = {
	hats: { kind: 'Char_Clothing_Hat', at: 1.65, height: 0.5, turn: 25 },
	glasses: { kind: 'Char_Accessory_Eyes', at: 1.65, height: 0.36, turn: 25 },
	shirts: { kind: 'Char_Clothing_Torso_0', at: 1.23, height: 0.95, turn: 20 },
	jackets: { kind: 'Char_Clothing_Torso_1', at: 1.18, height: 1.05, turn: 20 },
	belts: { kind: 'Char_Clothing_Torso_2', at: 1.05, height: 1, turn: 20 },
	pants: { kind: 'Char_Clothing_Legs', at: 0.56, height: 1.22, turn: 20 },
	shoes: { kind: 'Char_Clothing_Feet', at: 0.1, height: 0.52, turn: 50, part: 'left foot' },
	gloves: { kind: 'Char_Clothing_Hands', at: 0, height: 0.36, turn: 40, part: 'left hand' },
	undersuits: { kind: 'Char_Armor_Undersuit', at: 0.9, height: 1.95, turn: 20 },
	helmets: { kind: 'Char_Armor_Helmet', at: 1.66, height: 0.6, turn: 25 },
	cores: { kind: 'Char_Armor_Torso', at: 1.25, height: 0.9, turn: 20 },
	arms: { kind: 'Char_Armor_Arms', at: 1.15, height: 1, turn: 40 },
	legs: { kind: 'Char_Armor_Legs', at: 0.56, height: 1.22, turn: 20 },
	backpacks: { kind: 'Char_Armor_Backpack', at: 1.25, behind: 0.25, height: 1.15, turn: 150, with: ['cds_legacy_armor_heavy_core_01_01_01'] }
};

export function slotOf(name: string): Slot {
	const lower = name.toLowerCase();
	const slot = SLOTS[lower] ?? SLOTS[`${lower}s`];
	if (!slot) throw new Error(`no clothes ${name}: there are ${Object.keys(SLOTS).join(', ')}`);
	return slot;
}

/** Maker, thing and its number; what comes after is its cut and colour. */
const modelOf = (record: string) => /^.*?_\d+(?=_|$)/.exec(record.toLowerCase())?.[0] ?? record.toLowerCase();

/** What of a slot has all the words in its record or label: one of each model with how many more there are, or with `each` all. */
export function garments(all: ItemSummary[], slot: Slot, query: string, each: boolean): { what: ItemSummary; alike: number }[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const models = new Map<string, { what: ItemSummary; alike: number }>();
	const hits = all.filter((i) => i.kind.split('/')[0] === slot.kind && fits(words, `${i.record} ${i.label}`));
	hits.sort((a, b) => (a.record < b.record ? -1 : 1));
	for (const what of hits) {
		// Without a name in the game they are tests and props, most with nothing to see.
		if (/placeholder/i.test(what.label) && !words.length) continue;
		const model = each ? what.record : modelOf(what.record);
		const known = models.get(model);
		if (known) known.alike++;
		else models.set(model, { what, alike: 0 });
	}
	return [...models.values()];
}
