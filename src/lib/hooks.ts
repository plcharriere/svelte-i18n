import { AsyncLocalStorage } from 'node:async_hooks';
import { isRedirect, type RequestEvent, type ServerLoadEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { setServerLocaleAccessor, setServerRequestAccessor } from './active-locale.ts';
import { fallbackChain, getCurrentConfig, hasLocale } from './config.ts';
import { getCachedDictionary, loadChain } from './dictionary.ts';
import { manifest as builtinManifest } from './manifest.ts';
import { languageTag } from './intl-locale.ts';
import { extractPathLocale } from './path-locale.ts';
import { ALL_KEYS, pruneDicts } from './prune.ts';
import { queryParam, resolveActiveLocale } from './resolver.ts';
import { getSeoLinks } from './seo.ts';
import { HELD_HEADER, idOf, withoutHeld, type Texts } from './shared-texts.ts';
import { localizeLocation, localizeRedirect, rewriteLinks } from './ssr-rewrite.ts';
import type {
	Dictionary,
	I18nPageData,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';
import { warn } from './warnings.ts';

// The active locale and the URL of the request being handled, read by t(), localizeHref() and
// friends on the server. Per request, so concurrent requests can't see each other's. `asked` is the
// `?lang=` of a data request, for those its loads make.
type CurrentRequest = { locale: LocaleCode; path?: string; host?: string; asked?: LocaleCode };
const currentRequest = new AsyncLocalStorage<CurrentRequest>();
setServerLocaleAccessor(() => currentRequest.getStore()?.locale);
setServerRequestAccessor(() => currentRequest.getStore());

/**
 * Run `run` with another locale than the visitor's, for what isn't for them, such as an e-mail in its
 * reader's language:
 *
 *   const subject = await withLocale(user.locale, () => t('mail.subject'));
 *
 * `t()`, `localizeHref()` and `getCurrentLocale()` use it until what `run` returns settles. It also
 * works outside a request. A locale the app doesn't have gives the default one, with a warning.
 */
export async function withLocale<R>(locale: LocaleCode, run: () => R): Promise<Awaited<R>> {
	const config = getCurrentConfig();
	if (!hasLocale(config, locale)) {
		warn('unknown-locale', `withLocale(): no locale "${locale}"; used "${config.defaultLocale}".`);
		locale = config.defaultLocale;
	}
	await loadChain(locale, config);
	return await currentRequest.run({ ...currentRequest.getStore(), locale }, run);
}

export type I18nLocals = Required<Omit<I18nPageData, 'seo'>>;

export interface I18nKeyManifest {
	/** The keys of each page, by route id. */
	routes: Record<string, string[]>;
	/** The keys of each layout, by the id of its folder (`/`, `/(app)`). The routes under it get them
	 *  too, and the browser receives them once. */
	layouts?: Record<string, string[]>;
	/** The keys of the page shown for a URL no route matches, besides those of the root layout. */
	notFound?: string[];
}

export interface I18nHandleOptions {
	/** Per-route key manifest. Defaults to the one emitted by the Vite plugin
	 * (`svelteI18n()`). Provide explicitly to override or to supply your own. */
	keyManifest?: I18nKeyManifest;
}

type PrunedEntry = { sources: Dictionary[]; texts: Texts; id?: string };

// How many pruned results a handle keeps. Each costs about 75 bytes per key, so routes × locales
// of them would reach hundreds of megabytes on a large site; building one again takes well under
// a millisecond.
const MAX_PRUNED_ENTRIES = 1000;
const NO_TEXTS: Dictionary = {};

export function createI18nHandle(options: I18nHandleOptions = {}): Handle {
	const manifest = options.keyManifest ?? builtinManifest;
	// The texts of each page and layout per locale, reused while the source dictionaries are the same
	// objects (they are, once loaded). The most recently used ones are kept: a Map iterates in
	// insertion order, so a hit is moved to the end and the first entry is the one to drop.
	const pruned = new Map<string, PrunedEntry>();

	/** The texts of `keys` in the locale's fallback chain, each key once. `name` tells them apart. */
	const textsFor = (name: string, keys: string[], code: LocaleCode, config: ResolvedI18nConfig): PrunedEntry => {
		const chain = fallbackChain(code, config);
		const sources = chain.map((c) => getCachedDictionary(c) ?? NO_TEXTS);
		const cacheKey = `${name}\u0000${code}`;
		let entry = pruned.get(cacheKey);
		if (entry) pruned.delete(cacheKey);
		if (entry?.sources.length !== sources.length || entry.sources.some((d, i) => d !== sources[i])) {
			const dictionaries = Object.fromEntries(chain.map((c, i) => [c, sources[i]]));
			entry = { sources, texts: pruneDicts(chain, dictionaries, keys) };
			if (pruned.size >= MAX_PRUNED_ENTRIES) pruned.delete(pruned.keys().next().value!);
		}
		pruned.set(cacheKey, entry);
		return entry;
	};

	/** The texts a page brings to the browser: every key, when the manifest doesn't list its route. */
	const deliveredTexts = (
		code: LocaleCode,
		routeId: string | null | undefined,
		config: ResolvedI18nConfig
	): Required<Pick<I18nPageData, 'dictionaries' | 'shared'>> => {
		const share = (name: string, keys: string[]) => {
			const entry = textsFor(name, keys, code, config);
			return { id: (entry.id ??= idOf(entry.texts)), dictionaries: entry.texts };
		};
		const own = !routeId
			? manifest.notFound
			: Object.hasOwn(manifest.routes, routeId)
				? manifest.routes[routeId]
				: undefined;
		const layouts = layoutsOf(routeId ?? '/', manifest);
		if (!own || [own, ...layouts.map(([, keys]) => keys)].some((keys) => keys.includes(ALL_KEYS))) {
			return { dictionaries: {}, shared: [share(ALL_KEYS, [ALL_KEYS])] };
		}
		return {
			dictionaries: textsFor(`page ${routeId ?? ''}`, own, code, config).texts,
			shared: layouts.map(([id, keys]) => share(`layout ${id}`, keys))
		};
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
			...deliveredTexts(code, event.route?.id, config)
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
		if (localized) response = await localizeRedirect(response, event, code, config);
		return withVary(response, event.isDataRequest, config);
	};
}

/** The layouts with texts that a route sits in, outermost first, and their keys. */
function layoutsOf(routeId: string, { layouts = {} }: I18nKeyManifest): [id: string, keys: string[]][] {
	const folders = routeId.split('/').slice(1).filter(Boolean);
	const ids = ['/', ...folders.map((_, i) => '/' + folders.slice(0, i + 1).join('/'))];
	return ids.flatMap((id) => (Object.hasOwn(layouts, id) && layouts[id].length > 0 ? [[id, layouts[id]]] : []));
}

/** Tell caches what the response depends on besides its URL: in cookie mode, what picks the locale; for
 *  a page's data, the texts the browser has. SvelteKit forbids caching the latter, unless a load sets
 *  its own `cache-control`. */
function withVary(response: Response, isData: boolean, config: ResolvedI18nConfig): Response {
	const caching = response.headers.get('cache-control');
	if (isData ? !caching || caching.includes('no-store') : !response.headers.get('content-type')?.startsWith('text/html')) {
		return response;
	}
	const names = isData ? [HELD_HEADER] : [];
	if (config.mode === 'cookie') names.push('Cookie', ...(config.detectLocale ? ['Accept-Language'] : []));
	const vary = (response.headers.get('vary') ?? '').toLowerCase().split(/[\s,]+/);
	const missing = names.filter((name) => !vary.includes('*') && !vary.includes(name.toLowerCase()));
	if (missing.length === 0) return response;
	const headers = new Headers(response.headers);
	headers.append('vary', missing.join(', '));
	const { status, statusText } = response;
	return new Response(response.body, { status, statusText, headers });
}

type PageEvent = Pick<RequestEvent, 'locals' | 'url'> & Partial<RequestEvent> & Partial<Pick<ServerLoadEvent, 'untrack'>>;

/**
 * The data `<I18n />` needs, for the root `+layout.server.ts`:
 *
 *   export const load = (event) => ({ i18n: getI18nPageData(event) });
 *
 * SvelteKit runs that load again whenever its result would differ, so each route's texts reach the
 * browser, without those the browser says it has. It adds the SEO links for the page.
 */
export function getI18nPageData(event: PageEvent): I18nPageData {
	const { locals, url, request, isDataRequest } = event;
	const i18n = locals.i18n;
	if (!i18n) {
		throw new Error(
			'[svelte-i18n] getI18nPageData(): no `locals.i18n`. Add `createI18nHandle()` to hooks.server.ts.'
		);
	}
	const shared = isDataRequest && request ? withoutHeld(i18n.shared, request) : i18n.shared;
	const seoLinks = () => getSeoLinks({ url, locale: i18n.locale });
	return { ...i18n, shared, seo: trackPage(event) ? event.untrack!(seoLinks) : seoLinks() };
}

/**
 * Read what the page data depends on, and nothing else: SvelteKit re-runs a load when something it
 * read changes. `false` if that takes the whole URL: in path mode only the path has the locale, and
 * SvelteKit can't tell a change of path from one of the query, such as `?sort=price`.
 */
function trackPage({ url, route, params, untrack }: PageEvent): boolean {
	const config = getCurrentConfig();
	if (config.mode === 'path' || !route || !params || !untrack) return false;
	const routeId = route.id ?? '';
	if (config.mode === 'cookie') queryParam(url, 'lang');
	if (config.seo) {
		// The SEO links have the page's path. The names come from the route: `params` lacks the optional ones left out.
		for (const [, name] of routeId.matchAll(/\[(?:\.\.\.)?(\w+)/g)) void params[name];
		for (const name of config.seoKeepParams) queryParam(url, name);
	}
	return true;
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
