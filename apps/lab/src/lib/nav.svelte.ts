// Navigation model. Components read `nav.groups` and never build routes
// themselves, so adding a destination is one edit here. The types are the
// kit's.
import type { NavGroup, NavItem } from '@veelume/ui';
import { Boxes, Film, Images, PersonStanding, Rocket } from 'lucide-svelte';

/** Destinations that exist regardless of configuration. */
const coreItems: NavItem[] = [
	{ label: 'Items', icon: Boxes, path: '/items' },
	{ label: 'Figure', icon: PersonStanding, path: '/figure' },
	{ label: 'Clips', icon: Film, path: '/clips' },
	{ label: 'Ships', icon: Rocket, path: '/ships' },
	{ label: 'Checks', icon: Images, path: '/checks' }
];

class Nav {
	get groups(): NavGroup[] {
		return [{ items: coreItems }];
	}
}

export const nav = new Nav();
