import type { Dictionary, LocaleCode } from './types.ts';

/**
 * Key-manifest entries (see the Vite plugin): a key (`cart.title`, or a subtree such as `cart`),
 * a prefix ending in `*` (`errors.*`, from `` t(`errors.${code}`) ``), or `*` alone: every key,
 * for a route that calls t() with a key the scanner can't see.
 */
export const ALL_KEYS = '*';

/**
 * The dictionaries of `chain` (most specific first) cut down to `keys`. Each key ships once, from
 * the first locale that has it: a fallback only carries the keys the locales before it lack.
 */
export function pruneDicts(
	chain: LocaleCode[],
	dicts: Record<LocaleCode, Dictionary>,
	keys: string[]
): Record<LocaleCode, Dictionary> {
	if (keys.includes(ALL_KEYS)) return dicts;
	const wanted = expandPrefixes(chain, dicts, keys);
	const out: Record<LocaleCode, Dictionary> = {};
	const claimed = new Set<string>();
	for (const code of chain) {
		const dict = dicts[code];
		if (!dict) continue;
		const picked: Dictionary = {};
		for (const key of wanted) {
			if (claimed.has(key)) continue;
			const value = lookup(dict, key);
			if (value === undefined) continue;
			setAt(picked, key, value);
			claimed.add(key);
		}
		out[code] = picked;
	}
	return out;
}

/** `keys` with each `prefix*` replaced by the leaf keys under it, in any locale of the chain. */
function expandPrefixes(
	chain: LocaleCode[],
	dicts: Record<LocaleCode, Dictionary>,
	keys: string[]
): Iterable<string> {
	if (!keys.some((k) => k.endsWith('*'))) return keys;
	const out = new Set<string>();
	for (const key of keys) {
		if (!key.endsWith('*')) {
			out.add(key);
			continue;
		}
		const prefix = key.slice(0, -1);
		for (const code of chain) {
			const dict = dicts[code];
			if (dict) collectLeaves(dict, '', prefix, out);
		}
	}
	return out;
}

function collectLeaves(node: Dictionary, path: string, prefix: string, out: Set<string>): void {
	for (const name of Object.keys(node)) {
		const key = path ? `${path}.${name}` : name;
		const value = node[name];
		if (typeof value === 'string') {
			if (key.startsWith(prefix)) out.add(key);
		} else if (value && typeof value === 'object') {
			// Descend only where the prefix can still match: `errors` for `errors.http_`.
			if (key.startsWith(prefix) || prefix.startsWith(key + '.')) {
				collectLeaves(value, key, prefix, out);
			}
		}
	}
}

/** The value (message or subtree) at a dotted key: own properties only, so `constructor` or
 *  `__proto__` never reach Object.prototype. */
function lookup(dict: Dictionary, key: string): Dictionary | string | undefined {
	let node: unknown = dict;
	for (const part of key.split('.')) {
		if (!node || typeof node !== 'object' || part === '__proto__') return undefined;
		if (!Object.hasOwn(node, part)) return undefined;
		node = (node as Record<string, unknown>)[part];
	}
	return node as Dictionary | string | undefined;
}

/** Set a value found by `lookup` (so no `__proto__` segment) at its dotted key. */
function setAt(out: Dictionary, key: string, value: Dictionary | string): void {
	const parts = key.split('.');
	let dst: Dictionary = out;
	for (let i = 0; i < parts.length - 1; i++) {
		const next = Object.hasOwn(dst, parts[i]) ? dst[parts[i]] : undefined;
		if (typeof next === 'object' && next !== null) {
			dst = next;
		} else {
			const created: Dictionary = {};
			dst[parts[i]] = created;
			dst = created;
		}
	}
	dst[parts[parts.length - 1]] = value;
}

export function hasKey(dict: Dictionary, key: string): boolean {
	return lookup(dict, key) !== undefined;
}

export function pickKeys(dict: Dictionary, keys: string[]): Dictionary {
	const out: Dictionary = {};
	for (const key of keys) {
		const value = lookup(dict, key);
		if (value !== undefined) setAt(out, key, value);
	}
	return out;
}
