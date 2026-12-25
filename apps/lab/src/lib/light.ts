import type { CellOptions } from '@veelume/sc-render';

/** How bright the lab shows an inventory cell, unless a page's sliders say otherwise. */
export const INVENTORY_LIGHT = { lightScale: 2, ambient: 0.15, toneMap: 'linear', rimScale: 1, env: 2 } satisfies CellOptions;
