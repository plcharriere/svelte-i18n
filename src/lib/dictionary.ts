import { fallbackChain, isInParentChain } from './config.ts';
import type {
	Dictionary,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';
import { warn } from './warnings.ts';

type FlatEntry = { locale: LocaleCode; message: string };

const cache: Map<LocaleCode, Dictionary> = new Map();
const pending: Map<LocaleCode, Promise<Dictionary>> = new Map();
const flatCache: Map<LocaleCode, Map<string, FlatEntry>> = new Map();
const warnedFallback = new Set<string>();
const warnedMissing = new Set<string>();

export function primeDictionary(code: LocaleCode, dict: Dictionary): void {
	if (cache.get(code) === dict) return;
	cache.set(code, dict);
	flatCache.clear();
}

export function getCachedDictionary(code: LocaleCode): Dictionary | undefined {
	return cache.get(code);
}

export async function loadDictionary(
	code: LocaleCode,
	config: ResolvedI18nConfig
): Promise<Dictionary | undefined> {
	const existing = cache.get(code);
	if (existing) return existing;
	const inFlight = pending.get(code);
	if (inFlight) return inFlight;
	const loader = Object.hasOwn(config.loaders, code) ? config.loaders[code] : undefined;
	if (!loader) {
		warn('missing-loader', `No locale loader registered for "${code}".`);
		return undefined;
	}
	const promise = (async () => {
		const mod = await loader();
		const dict =
			mod && typeof mod === 'object' && 'default' in mod
				? (mod as { default: Dictionary }).default
				: (mod as Dictionary);
		cache.set(code, dict);
		flatCache.clear();
		return dict;
	})();
	pending.set(code, promise);
	try {
		return await promise;
	} finally {
		pending.delete(code);
	}
}

export async function loadChain(
	code: LocaleCode,
	config: ResolvedI18nConfig
): Promise<void> {
	const chain = fallbackChain(code, config);
	await Promise.all(chain.map((c) => loadDictionary(c, config)));
}

function flattenInto(
	dict: Dictionary,
	prefix: string,
	locale: LocaleCode,
	out: Map<string, FlatEntry>
): void {
	for (const key of Object.keys(dict)) {
		const value = dict[key];
		const path = prefix ? `${prefix}.${key}` : key;
		if (typeof value === 'string') {
			if (!out.has(path)) out.set(path, { locale, message: value });
		} else if (value && typeof value === 'object') {
			flattenInto(value as Dictionary, path, locale, out);
		}
	}
}

function getFlatView(
	locale: LocaleCode,
	config: ResolvedI18nConfig
): Map<string, FlatEntry> {
	let flat = flatCache.get(locale);
	if (flat) return flat;
	flat = new Map();
	const chain = fallbackChain(locale, config);
	for (const code of chain) {
		const dict = cache.get(code);
		if (dict) flattenInto(dict, '', code, flat);
	}
	flatCache.set(locale, flat);
	return flat;
}

/**
 * Look `key` up along `locale`'s fallback chain. `quiet` skips the diagnostics, for lookups made
 * before the client has its dictionaries (see `t()`).
 */
export function resolveMessage(
	key: string,
	locale: LocaleCode,
	config: ResolvedI18nConfig,
	quiet = false
): FlatEntry | undefined {
	const entry = getFlatView(locale, config).get(key);
	const warnKey = `${locale}::${key}`;
	if (!entry) {
		if (!quiet && !warnedMissing.has(warnKey)) {
			// Marked only once warn() returns: in strict mode it throws, and it must keep throwing.
			warn('missing-key', `Translation key "${key}" not found in any locale.`);
			warnedMissing.add(warnKey);
		}
		return undefined;
	}
	// Inheriting from a parent is not a fallback, even when the parent is the default locale
	// (`en-GB` → `en`): only the default appended at the end of the chain counts.
	if (
		!quiet &&
		entry.locale === config.defaultLocale &&
		!isInParentChain(locale, config.defaultLocale, config) &&
		!warnedFallback.has(warnKey)
	) {
		warn(
			'fallback-to-default',
			`Key "${key}" missing from "${locale}"; used default "${config.defaultLocale}".`
		);
		warnedFallback.add(warnKey);
	}
	return entry;
}

export function clearDictionaryCache(): void {
	cache.clear();
	pending.clear();
	flatCache.clear();
	warnedFallback.clear();
	warnedMissing.clear();
}
