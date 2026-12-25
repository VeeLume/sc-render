// Where a figure can wear something.
import type { ItemSummary } from '$lib/bindings';

export interface Slot {
	id: string;
	label: string;
	/** The game's item types that go there. */
	types: string[];
}

export const GROUPS: { label: string; slots: Slot[] }[] = [
	{
		label: 'Head',
		slots: [
			{ id: 'hat', label: 'Hat', types: ['Char_Clothing_Hat'] },
			{ id: 'eyes', label: 'Eyewear', types: ['Char_Accessory_Eyes'] }
		]
	},
	{
		label: 'Clothing',
		slots: [
			{ id: 'liner', label: 'Liner', types: ['Char_Clothing_Liner'] },
			{ id: 'shirt', label: 'Shirt', types: ['Char_Clothing_Torso_0'] },
			{ id: 'jacket', label: 'Jacket', types: ['Char_Clothing_Torso_1'] },
			{ id: 'belt', label: 'Belt', types: ['Char_Clothing_Torso_2'] },
			{ id: 'hands', label: 'Gloves', types: ['Char_Clothing_Hands'] },
			{ id: 'trousers', label: 'Trousers', types: ['Char_Clothing_Legs'] },
			{ id: 'shoes', label: 'Shoes', types: ['Char_Clothing_Feet'] }
		]
	},
	{
		label: 'Armor',
		slots: [
			{ id: 'undersuit', label: 'Undersuit', types: ['Char_Armor_Undersuit'] },
			{ id: 'helmet', label: 'Helmet', types: ['Char_Armor_Helmet'] },
			{ id: 'chest', label: 'Chest', types: ['Char_Armor_Torso'] },
			{ id: 'arms', label: 'Arms', types: ['Char_Armor_Arms'] },
			{ id: 'legs', label: 'Legs', types: ['Char_Armor_Legs'] },
			{ id: 'backpack', label: 'Backpack', types: ['Char_Armor_Backpack', 'Char_Clothing_Backpack'] }
		]
	}
];
export const SLOTS = GROUPS.flatMap((g) => g.slots);

const typeOf = (i: ItemSummary) => i.kind.split('/')[0];
export const slotOf = (i: ItemSummary | undefined): Slot | undefined => i && SLOTS.find((s) => s.types.includes(typeOf(i)));

/** The items for a slot that have a name of their own; test records have none. */
export const choicesFor = (slot: Slot, items: Iterable<ItemSummary>) =>
	[...items].filter((i) => slot.types.includes(typeOf(i)) && i.label !== i.record && !i.label.includes('PLACEHOLDER'));
