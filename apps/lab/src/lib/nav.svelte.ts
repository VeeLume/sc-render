// Navigation model. Components read `nav.groups` and never build routes
// themselves, so adding a destination is one edit here. The types are the
// kit's.
import type { NavGroup, NavItem } from '@veelume/ui';
import Clips from './icons/Clips.svelte';
import Figure from './icons/Figure.svelte';
import Ships from './icons/Ships.svelte';

/** Destinations that exist regardless of configuration. */
const coreItems: NavItem[] = [
	{ label: 'Items', icon: 'stock', path: '/items' },
	{ label: 'Figure', icon: Figure, path: '/figure' },
	{ label: 'Clips', icon: Clips, path: '/clips' },
	{ label: 'Ships', icon: Ships, path: '/ships' },
	{ label: 'Checks', icon: 'image', path: '/checks' }
];

class Nav {
	get groups(): NavGroup[] {
		return [{ items: coreItems }];
	}
}

export const nav = new Nav();
