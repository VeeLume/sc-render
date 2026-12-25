// What the lab remembers, with the check that an older value still fits.
import { storedValue } from '@veelume/ui';

export const storedText = (key: string, initial = '') => storedValue(key, initial, (v): v is string => typeof v === 'string');
export const storedFlag = (key: string, initial: boolean) => storedValue(key, initial, (v): v is boolean => typeof v === 'boolean');
export const storedChoice = <T extends string>(key: string, choices: readonly T[], initial = choices[0]) =>
	storedValue<T>(key, initial, (v): v is T => choices.includes(v as T));
export const storedWidth = (key: string) => storedValue<number | null>(key, null, (v): v is number | null => v === null || typeof v === 'number');
