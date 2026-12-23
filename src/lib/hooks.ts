import { AsyncLocalStorage } from 'node:async_hooks';
import { isRedirect, type RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { setServerLocaleAccessor, setServerRequestAccessor } from './active-locale.ts';
import { fallbackChain, getCurrentConfig } from './config.ts';
import { getCachedDictionary, loadChain } from './dictionary.ts';
import { manifest as builtinManifest } from './manifest.ts';
import { languageTag } from './intl-locale.ts';
import { extractPathLocale } from './path-locale.ts';
import { ALL_KEYS, pruneDicts } from './prune.ts';
import { resolveActiveLocale } from './resolver.ts';
import { getSeoLinks } from './seo.ts';
import { localizeLocation, localizeRedirect, rewriteLinks } from './ssr-rewrite.ts';
import type {
	Dictionary,
	I18nPageData,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';

// The active locale and the URL of the request being handled, read by t(), localizeHref() and
// friends on the server. Per request, so concurrent requests can't see each other's. `asked` is the
// `?lang=` of a data request, for those its loads make.
type CurrentRequest = { locale: LocaleCode; path: string; host: string; asked?: LocaleCode };
const currentRequest = new AsyncLocalStorage<CurrentRequest>();
setServerLocaleAccessor(() => currentRequest.getStore()?.locale);
setServerRequestAccessor(() => currentRequest.getStore());

export type I18nLocals = Required<Omit<I18nPageData, 'seo'>>;

export interface I18nKeyManifest {
	routes: Record<string, string[]>;
	/** The keys of the page shown for a URL no route matches: the root layout and error page. */
	notFound?: string[];
}

export interface I18nHandleOptions {
	/** Per-route key manifest. Defaults to the one emitted by the Vite plugin
	 * (`svelteI18n()`). Provide explicitly to override or to supply your own. */
	keyManifest?: I18nKeyManifest;
}

type PrunedEntry = { sources: Dictionary[]; result: Record<LocaleCode, Dictionary> };

// How many pruned results a handle keeps. Each costs about 75 bytes per key, so routes × locales
// of them would reach hundreds of megabytes on a large site; building one again takes well under
// a millisecond.
const MAX_PRUNED_ENTRIES = 1000;

export function createI18nHandle(options: I18nHandleOptions = {}): Handle {
	const manifest = options.keyManifest ?? builtinManifest;
	// Pruned dictionaries per route + locale, reused while the source dictionaries are the same
	// objects (they are, once loaded). The most recently used ones are kept: a Map iterates in
	// insertion order, so a hit is moved to the end and the first entry is the one to drop.
	const pruned = new Map<string, PrunedEntry>();

	/** The dictionaries shipped to the browser: the locale's fallback chain, pruned to the keys the
	 *  route uses when the manifest lists it, each key once. */
	const deliveredDictionaries = (
		code: LocaleCode,
		routeId: string | null | undefined,
		config: ResolvedI18nConfig
	): Record<LocaleCode, Dictionary> => {
		const chain = fallbackChain(code, config);
		const dictionaries: Record<LocaleCode, Dictionary> = {};
		for (const c of chain) {
			const dict = getCachedDictionary(c);
			if (dict) dictionaries[c] = dict;
		}
		const listed = !routeId
			? manifest.notFound
			: Object.hasOwn(manifest.routes, routeId)
				? manifest.routes[routeId]
				: undefined;
		const keys = listed && !listed.includes(ALL_KEYS) ? listed : [ALL_KEYS];

		// Routes that ship every key share one entry per locale.
		const cacheKey = `${keys[0] === ALL_KEYS ? ALL_KEYS : routeId}\u0000${code}`;
		const sources = chain.map((c) => dictionaries[c]);
		const hit = pruned.get(cacheKey);
		if (hit) pruned.delete(cacheKey);
		if (
			hit &&
			hit.sources.length === sources.length &&
			hit.sources.every((d, i) => d === sources[i])
		) {
			pruned.set(cacheKey, hit);
			return hit.result;
		}
		const result = pruneDicts(chain, dictionaries, keys);
		if (pruned.size >= MAX_PRUNED_ENTRIES) pruned.delete(pruned.keys().next().value!);
		pruned.set(cacheKey, { sources, result });
		return result;
	};

	return async ({ event, resolve }) => {
		const config = getCurrentConfig();
		let asked = event.isSubRequest ? currentRequest.getStore()?.asked : undefined;
		const resolution = resolveActiveLocale(event, config, asked);
		if (resolution.rejected) {
			return new Response('Not Found', { status: 404 });
		}
		const early = defaultLocalePathResponse(event, config);
		if (early) return early;

		const code = resolution.code;
		if (config.mode === 'cookie' && resolution.persistCookie) {
			// SvelteKit asks for a page's data when a link to it is only hovered, and nothing tells that
			// from a click. <I18n /> saves the locale of the links the visitor follows.
			if (event.isDataRequest || asked) {
				asked = resolution.persistCookie;
			} else {
				event.cookies.set(config.cookieName, resolution.persistCookie, {
					...config.cookieOptions,
					httpOnly: false // setLocale() writes it in the browser
				});
			}
		}

		await loadChain(code, config);
		const rtl = config.locales[code]?.rtl ?? false;
		event.locals.i18n = {
			locale: code,
			rtl,
			dictionaries: deliveredDictionaries(code, event.route?.id, config)
		};

		const dir = rtl ? 'rtl' : 'ltr';
		// Path mode, non-default locale: unprefixed links and redirects must carry the locale.
		const localized = config.mode === 'path' && code !== config.defaultLocale;
		let response: Response;
		try {
			response = await currentRequest.run({ locale: code, path: event.url.pathname, host: event.url.host, asked }, () =>
				resolve(event, {
					transformPageChunk: ({ html, done }) => {
						if (!done) return html;
						const out = html.replace('%locale%', languageTag(code)).replace('%dir%', dir);
						return localized ? rewriteLinks(out, code, config, event.url.pathname) : out;
					}
				})
			);
		} catch (error) {
			// A later handle in `sequence()` (e.g. an auth guard) can throw `redirect()` through
			// resolve; SvelteKit serializes it after we return, so localize it on the way out.
			if (localized && isRedirect(error)) {
				const location = localizeLocation(error.location, code, config, event.url);
				if (location) error.location = location;
			}
			throw error;
		}
		if (localized) return localizeRedirect(response, event, code, config);
		return config.mode === 'cookie' ? varyOnLocale(response, config) : response;
	};
}

/** Cookie mode: one URL has a page per locale, so a shared cache that keeps pages must be told what
 *  picks it. Data requests are never cached by SvelteKit. */
function varyOnLocale(response: Response, config: ResolvedI18nConfig): Response {
	if (!response.headers.get('content-type')?.startsWith('text/html')) return response;
	const vary = (response.headers.get('vary') ?? '').toLowerCase().split(/[\s,]+/);
	const missing = ['Cookie', ...(config.detectLocale ? ['Accept-Language'] : [])].filter(
		(name) => !vary.includes('*') && !vary.includes(name.toLowerCase())
	);
	if (missing.length === 0) return response;
	const headers = new Headers(response.headers);
	headers.append('vary', missing.join(', '));
	const { status, statusText } = response;
	return new Response(response.body, { status, statusText, headers });
}

/**
 * The data `<I18n />` needs, for the root `+layout.server.ts`:
 *
 *   export const load = (event) => ({ i18n: getI18nPageData(event) });
 *
 * It reads `url`, so SvelteKit re-runs the load on every client navigation and each route's
 * dictionaries reach the browser, and it adds the SEO links for the page.
 */
export function getI18nPageData({ locals, url }: Pick<RequestEvent, 'locals' | 'url'>): I18nPageData {
	const i18n = locals.i18n;
	if (!i18n) {
		throw new Error(
			'[svelte-i18n] getI18nPageData(): no `locals.i18n`. Add `createI18nHandle()` to hooks.server.ts.'
		);
	}
	return { ...i18n, seo: getSeoLinks({ url, locale: i18n.locale }) };
}

/**
 * Path mode: what to answer a request for the default locale's prefixed URL (`/en/about` when the
 * default is `en`), per `defaultLocalePath` — or `undefined` to serve it normally.
 */
function defaultLocalePathResponse(
	event: RequestEvent,
	config: ResolvedI18nConfig
): Response | undefined {
	if (config.mode !== 'path' || config.defaultLocalePath === 'allow') return undefined;
	const { code, rest } = extractPathLocale(event.url.pathname, config);
	if (code !== config.defaultLocale) return undefined;
	if (config.defaultLocalePath === '404') {
		return new Response('Not Found', { status: 404 });
	}
	// A root-relative Location, as `redirect(301, '/about')` gives: behind a proxy the server's own
	// origin isn't always the public one. The query comes from a copy of the URL: SvelteKit makes
	// `event.url.search` throw while prerendering.
	const { search } = new URL(event.url);
	// 301 lets browsers turn a POST (a form action on `/en/...`) into a GET and drop the body;
	// 308 keeps the method.
	const method = event.request.method;
	return new Response(null, {
		status: method === 'GET' || method === 'HEAD' ? 301 : 308,
		headers: { Location: rest + search }
	});
}
