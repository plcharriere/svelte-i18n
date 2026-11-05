import { fallbackChain, isInParentChain, peekCurrentConfig } from './config.ts';
import type {
	Dictionary,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';
import { warn } from './warnings.ts';

type FlatEntry = { locale: LocaleCode; message: string };

type DictCache = {
	cache: Map<LocaleCode, Dictionary>;
	pending: Map<LocaleCode, Promise<Dictionary>>;
	flatCache: Map<LocaleCode, Map<string, FlatEntry>>;
	warnedFallback: Set<string>;
	warnedMissing: Set<string>;
};

const caches = new WeakMap<ResolvedI18nConfig, DictCache>();

function getCache(config: ResolvedI18nConfig): DictCache {
	let c = caches.get(config);
	if (!c) {
		c = {
			cache: new Map(),
			pending: new Map(),
			flatCache: new Map(),
			warnedFallback: new Set(),
			warnedMissing: new Set()
		};
		caches.set(config, c);
	}
	return c;
}

export function primeDictionary(
	code: LocaleCode,
	dict: Dictionary,
	config: ResolvedI18nConfig | undefined = peekCurrentConfig()
): void {
	if (!config) return;
	const c = getCache(config);
	if (c.cache.get(code) === dict) return;
	c.cache.set(code, dict);
	c.flatCache.clear();
}

export function getCachedDictionary(
	code: LocaleCode,
	config: ResolvedI18nConfig | undefined = peekCurrentConfig()
): Dictionary | undefined {
	if (!config) return undefined;
	return getCache(config).cache.get(code);
}

export async function loadDictionary(
	code: LocaleCode,
	config: ResolvedI18nConfig
): Promise<Dictionary | undefined> {
	const c = getCache(config);
	const existing = c.cache.get(code);
	if (existing) return existing;
	const inFlight = c.pending.get(code);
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
		c.cache.set(code, dict);
		c.flatCache.clear();
		return dict;
	})();
	c.pending.set(code, promise);
	try {
		return await promise;
	} finally {
		c.pending.delete(code);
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
	const c = getCache(config);
	let flat = c.flatCache.get(locale);
	if (flat) return flat;
	flat = new Map();
	const chain = fallbackChain(locale, config);
	for (const code of chain) {
		const dict = c.cache.get(code);
		if (dict) flattenInto(dict, '', code, flat);
	}
	c.flatCache.set(locale, flat);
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
	const c = getCache(config);
	const entry = getFlatView(locale, config).get(key);
	const warnKey = `${locale}::${key}`;
	if (!entry) {
		if (!quiet && !c.warnedMissing.has(warnKey)) {
			// Marked only once warn() returns: in strict mode it throws, and it must keep throwing.
			warn('missing-key', `Translation key "${key}" not found in any locale.`);
			c.warnedMissing.add(warnKey);
		}
		return undefined;
	}
	// Inheriting from a parent is not a fallback, even when the parent is the default locale
	// (`en-GB` → `en`): only the default appended at the end of the chain counts.
	if (
		!quiet &&
		entry.locale === config.defaultLocale &&
		!isInParentChain(locale, config.defaultLocale, config) &&
		!c.warnedFallback.has(warnKey)
	) {
		warn(
			'fallback-to-default',
			`Key "${key}" missing from "${locale}"; used default "${config.defaultLocale}".`
		);
		c.warnedFallback.add(warnKey);
	}
	return entry;
}

export function clearDictionaryCache(): void {
	const config = peekCurrentConfig();
	if (!config) return;
	const c = getCache(config);
	c.cache.clear();
	c.pending.clear();
	c.flatCache.clear();
	c.warnedFallback.clear();
	c.warnedMissing.clear();
}
