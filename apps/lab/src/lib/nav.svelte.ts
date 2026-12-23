// Navigation model. Components read `nav.groups` and never build routes
// themselves, so adding a destination is one edit here. The types are the
// kit's.
import type { NavGroup, NavItem } from '@veelume/ui';
import { Boxes, PersonStanding, Rocket, Shirt } from 'lucide-svelte';

/** Destinations that exist regardless of configuration. */
const coreItems: NavItem[] = [
	{ label: 'Items', icon: Boxes, path: '/items' },
	{ label: 'Character', icon: PersonStanding, path: '/character' },
	{ label: 'Try on', icon: Shirt, path: '/try-on' },
	{ label: 'Ships', icon: Rocket, path: '/ships' }
];

class Nav {
	get groups(): NavGroup[] {
		return [{ items: coreItems }];
	}
}

export const nav = new Nav();
