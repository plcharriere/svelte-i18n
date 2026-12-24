import { DEV } from 'esm-env';
import { isLocaleOverridden } from './active-locale.ts';
import { fallbackChain, getCurrentConfig, hasLocale, isInParentChain } from './config.ts';
import { textsOf } from './shared-texts.ts';
import type {
	Dictionary,
	I18nPageData,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';
import { clearReportedWarnings, notice, warn, warnOnce } from './warnings.ts';

// Defined by the Vite plugin; without it, the browser build holds every locale file.
declare const __SVELTE_I18N_CLIENT_LOCALES__: boolean | undefined;
const KEEPS_CLIENT_LOCALES =
	typeof __SVELTE_I18N_CLIENT_LOCALES__ === 'undefined' || __SVELTE_I18N_CLIENT_LOCALES__;

export type MessageEntry = {
	/** The locale whose dictionary holds the message. */
	locale: LocaleCode;
	message: string;
	/**
	 * The locale whose plural, number and date rules format it: the active locale when the message
	 * is in the same language (`en-GB` showing `en`'s text formats en-GB dates), otherwise the
	 * message's own (a French page falling back to English text keeps English plural rules).
	 */
	formatLocale: LocaleCode;
	/** Served by the default locale as a cross-language fallback, not inherited from a parent. */
	isFallback: boolean;
	/** The fallback diagnostic for this entry was already reported. */
	reported?: boolean;
};

/** Per active locale: its fallback chain and the messages looked up so far. */
type LocaleView = { chain: LocaleCode[]; entries: Map<string, MessageEntry> };

/** What a locale module holds with the plugin's `localeAssets`: not its texts, but how to read them. */
type AssetReader = () => Promise<Dictionary>;

const cache: Map<LocaleCode, Dictionary> = new Map();
const pending: Map<LocaleCode, Promise<Dictionary | AssetReader>> = new Map();

// Views are filled lazily, one key at a time, so swapping a dictionary (every client navigation
// primes the route's pruned dictionaries) costs nothing until keys are looked up again. They hold
// only keys that exist, so their size is bounded by the dictionaries.
let views = new Map<LocaleCode, LocaleView>();
let viewsConfig: ResolvedI18nConfig | undefined;

export function primeDictionary(code: LocaleCode, dict: Dictionary): void {
	if (cache.get(code) === dict) return;
	cache.set(code, dict);
	views.clear();
}

export function getCachedDictionary(code: LocaleCode): Dictionary | undefined {
	return cache.get(code);
}

export async function loadDictionary(
	code: LocaleCode,
	config: ResolvedI18nConfig = getCurrentConfig()
): Promise<Dictionary | undefined> {
	const existing = cache.get(code);
	if (existing) return existing;
	const inFlight = pending.get(code);
	if (inFlight) return readTexts(code, inFlight);
	const loader = Object.hasOwn(config.loaders, code) ? config.loaders[code] : undefined;
	if (!loader) {
		// A variant with no translations of its own (`'en-GB': { parent: 'en' }`, kept for its
		// formatting rules) is valid and simply empty. A root locale without a loader is probably a
		// mistake: report it (in strict mode, on every request — the dictionary is cached only
		// once warn() returns).
		if (!(hasLocale(config, code) && config.locales[code].parent)) {
			warn('missing-loader', `No locale loader registered for "${code}".`);
		}
		const empty: Dictionary = {};
		cache.set(code, empty);
		views.clear();
		return empty;
	}
	if (DEV && typeof window !== 'undefined' && !KEEPS_CLIENT_LOCALES && !isLocaleOverridden()) {
		notice(
			'client-locales',
			`Locale "${code}" was loaded in the browser. The production build leaves the full locale ` +
				`files out, so this will fail there: pass \`svelteI18n({ clientLocales: true })\` to keep them.`
		);
	}
	const promise = (async () => {
		const mod = await loader();
		const texts =
			mod && typeof mod === 'object' && 'default' in mod
				? (mod as { default: Dictionary | AssetReader }).default
				: (mod as Dictionary);
		if (typeof texts !== 'function') primeDictionary(code, texts);
		return texts;
	})();
	pending.set(code, promise);
	try {
		return await readTexts(code, promise);
	} finally {
		pending.delete(code);
	}
}

/**
 * The texts of a locale module, once imported. Concurrent requests share the import, but each reads
 * a static asset itself until one has cached it: Cloudflare drops the I/O of a request that ends,
 * and any other request waiting for it would fail.
 */
async function readTexts(
	code: LocaleCode,
	module: Promise<Dictionary | AssetReader>
): Promise<Dictionary> {
	const texts = await module;
	if (typeof texts !== 'function') return texts;
	const read = await texts();
	// The first one read is kept: what's derived from a dictionary is reused while it's the same object.
	const cached = cache.get(code);
	if (cached) return cached;
	primeDictionary(code, read);
	return read;
}

export async function loadChain(
	code: LocaleCode,
	config: ResolvedI18nConfig = getCurrentConfig()
): Promise<void> {
	const chain = fallbackChain(code, config);
	if (chain.every((c) => cache.has(c))) return;
	await Promise.all(chain.map((c) => loadDictionary(c, config)));
}

function getView(locale: LocaleCode, config: ResolvedI18nConfig): LocaleView {
	if (viewsConfig !== config) {
		views = new Map();
		viewsConfig = config;
	}
	let view = views.get(locale);
	if (!view) {
		view = { chain: fallbackChain(locale, config), entries: new Map() };
		views.set(locale, view);
	}
	return view;
}

function readPath(dict: Dictionary | undefined, path: string[]): string | undefined {
	let node: unknown = dict;
	for (const segment of path) {
		if (!node || typeof node !== 'object' || !Object.hasOwn(node, segment)) {
			return undefined;
		}
		node = (node as Record<string, unknown>)[segment];
	}
	return typeof node === 'string' ? node : undefined;
}

const language = (code: LocaleCode) => code.split(/[-_]/)[0].toLowerCase();

/** The text of `key` in the first locale along `chain` that has it, as `read` finds it. */
function findEntry(
	key: string,
	locale: LocaleCode,
	chain: LocaleCode[],
	read: (code: LocaleCode, path: string[]) => string | undefined,
	config: ResolvedI18nConfig
): MessageEntry | undefined {
	const path = key.split('.');
	for (const owner of chain) {
		const message = read(owner, path);
		if (message === undefined) continue;
		return {
			locale: owner,
			message,
			formatLocale: language(owner) === language(locale) ? locale : owner,
			// Inheriting from a parent is not a fallback, even when the parent is the default
			// locale (`en-GB` → `en`): only the default appended at the end of the chain counts.
			isFallback:
				owner === config.defaultLocale &&
				!isInParentChain(locale, config.defaultLocale, config)
		};
	}
	return undefined;
}

const fromCache = (code: LocaleCode, path: string[]) => readPath(cache.get(code), path);

function lookup(
	key: string,
	locale: LocaleCode,
	config: ResolvedI18nConfig
): MessageEntry | undefined {
	const view = getView(locale, config);
	const hit = view.entries.get(key);
	if (hit) return hit;
	const entry = findEntry(key, locale, view.chain, fromCache, config);
	if (entry) view.entries.set(key, entry);
	return entry;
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
): MessageEntry | undefined {
	const entry = lookup(key, locale, config);
	return quiet ? entry : report(entry, key, locale, config);
}

// Lookups into a page's texts, which live as long as its page data.
type PageView = LocaleView & {
	read: (code: LocaleCode, path: string[]) => string | undefined;
	/** A part of the texts was left out, and isn't held here. */
	lacking: boolean;
};
const pageViews = new WeakMap<I18nPageData, PageView>();

function getPageView(page: I18nPageData, config: ResolvedI18nConfig): PageView {
	let view = pageViews.get(page);
	if (view) return view;
	const parts = textsOf(page);
	const lacking = parts.includes(undefined);
	const read = (code: LocaleCode, path: string[]) => {
		for (const texts of parts) {
			const text = texts && Object.hasOwn(texts, code) ? readPath(texts[code], path) : undefined;
			if (text !== undefined) return text;
		}
		// A part the browser has was left out of this data, and a server load reads it (`parent()`).
		return lacking ? fromCache(code, path) : undefined;
	};
	view = { chain: fallbackChain(page.locale, config), entries: new Map(), read, lacking };
	pageViews.set(page, view);
	return view;
}

/**
 * `resolveMessage` against a page's own texts (its `I18nPageData`) instead of the shared cache, which
 * in the browser may still hold the previous page's (see `t()`, `translator()`).
 */
export function resolveMessageIn(
	page: I18nPageData,
	key: string,
	config: ResolvedI18nConfig
): MessageEntry | undefined {
	const { locale } = page;
	const view = getPageView(page, config);
	let entry = view.entries.get(key);
	if (!entry) {
		entry = findEntry(key, locale, view.chain, view.read, config);
		if (entry) view.entries.set(key, entry);
		// The key may well be in it, and <I18n /> is about to reload the page.
		else if (view.lacking && typeof window !== 'undefined') return undefined;
	}
	return report(entry, key, locale, config, true);
}

function report(
	entry: MessageEntry | undefined,
	key: string,
	locale: LocaleCode,
	config: ResolvedI18nConfig,
	shipped = false
): MessageEntry | undefined {
	if (!entry) {
		warnOnce(
			'missing-key',
			`${locale}::${key}`,
			`Translation key "${key}" not found in any locale` +
				(shipped
					? `'s share for this page. If it exists, the route scanner missed the call that uses it.`
					: '.')
		);
		return undefined;
	}
	if (entry.isFallback && !entry.reported) {
		warnOnce(
			'fallback-to-default',
			`${locale}::${key}`,
			`Key "${key}" missing from "${locale}"; used default "${config.defaultLocale}".`
		);
		entry.reported = true;
	}
	return entry;
}

export function clearDictionaryCache(): void {
	cache.clear();
	pending.clear();
	views.clear();
	clearReportedWarnings();
}
