import { AsyncLocalStorage } from 'node:async_hooks';
import type { Handle, RequestEvent } from '@sveltejs/kit';
import { setServerLocaleAccessor } from './active-locale.ts';
import { fallbackChain, getCurrentConfig } from './config.ts';
import { getCachedDictionary, loadChain } from './dictionary.ts';
import { manifest as builtinManifest } from './manifest.ts';
import {
	extractPathLocale,
	localizeHref,
	LOCALIZED_ACTION_ATTR,
	LOCALIZED_HREF_ATTR
} from './path-locale.ts';
import { pruneDicts } from './prune.ts';
import { resolveActiveLocale } from './resolver.ts';
import {
	getServerLocale,
	runWithI18n,
	setStorage,
	type RequestI18nState
} from './ssr-store.ts';
import type {
	Dictionary,
	I18nPageData,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';

setServerLocaleAccessor(getServerLocale);

const als = new AsyncLocalStorage<RequestI18nState>();
setStorage({
	run: (state, fn) => als.run(state, fn),
	getStore: () => als.getStore()
});

export type I18nLocals = Required<Omit<I18nPageData, 'seo'>>;

export interface I18nKeyManifest {
	routes: Record<string, string[]>;
}

export interface I18nHandleOptions {
	/** Per-route key manifest. Defaults to the one emitted by the Vite plugin
	 * (`svelteI18n()`). Provide explicitly to override or to supply your own. */
	keyManifest?: I18nKeyManifest;
}

export function createI18nHandle(options: I18nHandleOptions = {}): Handle {
	const manifest = options.keyManifest ?? builtinManifest;
	return async ({ event, resolve }) => {
		const config = getCurrentConfig();
		const resolution = resolveActiveLocale(event, config);

		if (resolution.rejected) {
			return new Response('Not Found', { status: 404 });
		}

		if (config.mode === 'path' && config.defaultLocalePath !== 'allow') {
			const { code: urlCode, rest } = extractPathLocale(
				event.url.pathname,
				config
			);
			if (urlCode === config.defaultLocale) {
				if (config.defaultLocalePath === '404') {
					return new Response('Not Found', { status: 404 });
				}
				const target = new URL(event.url);
				target.pathname = rest;
				// 301 lets browsers turn a POST (a form action on `/en/...`) into a GET and drop the
				// body; 308 keeps the method.
				const method = event.request.method;
				return new Response(null, {
					status: method === 'GET' || method === 'HEAD' ? 301 : 308,
					headers: { Location: target.toString() }
				});
			}
		}

		if (config.mode === 'cookie' && resolution.persistCookie) {
			event.cookies.set(config.cookieName, resolution.persistCookie, {
				path: '/',
				maxAge: 60 * 60 * 24 * 365,
				sameSite: 'lax',
				httpOnly: false
			});
		}

		await loadChain(resolution.code, config);

		const rtl = config.locales[resolution.code]?.rtl ?? false;
		const chain = fallbackChain(resolution.code, config);
		const dictionaries: Record<LocaleCode, Dictionary> = {};
		for (const code of chain) {
			const dict = getCachedDictionary(code);
			if (dict) dictionaries[code] = dict;
		}

		const routeId = event.route?.id;
		const allowed = manifest && routeId ? manifest.routes[routeId] : undefined;
		const deliveredDicts = allowed
			? pruneDicts(chain, dictionaries, allowed)
			: dictionaries;

		event.locals.i18n = {
			locale: resolution.code,
			rtl,
			dictionaries: deliveredDicts
		};

		const dir = rtl ? 'rtl' : 'ltr';
		const localized =
			config.mode === 'path' && resolution.code !== config.defaultLocale;
		const response = await runWithI18n({ locale: resolution.code }, () =>
			resolve(event, {
				transformPageChunk: ({ html, done }) => {
					if (!done) return html;
					const out = html
						.replace('%locale%', resolution.code)
						.replace('%dir%', dir);
					return localized ? rewriteLinks(out, resolution.code, config) : out;
				}
			})
		);
		return localized
			? localizeRedirect(response, event, resolution.code, config)
			: response;
	};
}

// SvelteKit's JSON redirect bodies (`{"type":"redirect","location":…}`) are tiny; anything larger is
// page data and is passed through unread.
const MAX_REDIRECT_JSON_BYTES = 4096;

/**
 * Keep the active locale across redirects: `redirect(303, '/login')` from a load or action on
 * `/fr/account` should land on `/fr/login`, as an unprefixed `<a href>` would. Covers the
 * `Location` header of page requests and the JSON bodies SvelteKit sends instead for
 * `__data.json` requests and enhanced form actions — client-side redirect chains don't pass
 * through `beforeNavigate`, so the client can't fix them up.
 */
async function localizeRedirect(
	response: Response,
	event: RequestEvent,
	code: LocaleCode,
	config: ResolvedI18nConfig
): Promise<Response> {
	if (response.status >= 300 && response.status < 400) {
		const location = response.headers.get('location');
		const localized = location && localizeLocation(location, code, config, event.url);
		if (!localized) return response;
		const headers = new Headers(response.headers);
		headers.set('location', localized);
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}

	const isActionRequest = event.request.headers.get('x-sveltekit-action') === 'true';
	if (!event.isDataRequest && !isActionRequest) return response;
	if (!response.headers.get('content-type')?.startsWith('application/json')) return response;
	const length = Number(response.headers.get('content-length'));
	if (!(length > 0 && length <= MAX_REDIRECT_JSON_BYTES)) return response;

	let body: { type?: unknown; location?: unknown };
	try {
		body = JSON.parse(await response.clone().text());
	} catch {
		return response;
	}
	if (body?.type !== 'redirect' || typeof body.location !== 'string') return response;
	const localized = localizeLocation(body.location, code, config, event.url);
	if (!localized) return response;
	const headers = new Headers(response.headers);
	headers.delete('content-length');
	return new Response(JSON.stringify({ ...body, location: localized }), {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

/** The localized form of a same-origin, locale-free redirect target, or `undefined` to keep it. */
function localizeLocation(
	location: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	requestUrl: URL
): string | undefined {
	if (location.startsWith('/') && !location.startsWith('//')) {
		const path = location.replace(/[?#].*$/, '');
		if (extractPathLocale(path, config).code) return undefined;
		const localized = localizeHref(location, code, config);
		return localized === location ? undefined : localized;
	}
	let target: URL;
	try {
		target = new URL(location);
	} catch {
		return undefined; // relative (`../x`, `?q`): resolved against the already-localized URL
	}
	if (target.origin !== requestUrl.origin) return undefined;
	if (extractPathLocale(target.pathname, config).code) return undefined;
	const localized = localizeHref(`${target.pathname}${target.search}${target.hash}`, code, config);
	return `${target.origin}${localized}`;
}

// Opening `<a …>` and `<form …>` tags (not `<link>`, `<area>`, `<base>`…); quoted attribute values
// may contain `>`.
const LINK_TAG_RE = /<(a|form)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const HREF_ATTR_RE = /(\shref=)(["'])(\/[^"']*)\2/i;
const ACTION_ATTR_RE = /(\saction=)(["'])(\/[^"']*)\2/i;
const QUOTED_RE = /"[^"]*"|'[^']*'/g;
const DOWNLOAD_ATTR_RE = /\sdownload(?=[\s=>/]|$)/i;
const REL_EXTERNAL_RE = /\srel=(["'])[^"']*\bexternal\b[^"']*\1/i;

/**
 * Localize root-relative `<a href>` and `<form action>` values for the active (non-default)
 * locale. Values that already name a locale are explicit and left alone, and so are anchors with
 * `download` or `rel="external"`: they point at files or other apps, which reroute never serves
 * under a locale prefix (`/fr/brochure.pdf` would 404).
 */
function rewriteLinks(
	html: string,
	code: LocaleCode,
	config: ResolvedI18nConfig
): string {
	return html.replace(LINK_TAG_RE, (tag, name: string) => {
		const isForm = name.toLowerCase() === 'form';
		const marker = isForm ? LOCALIZED_ACTION_ATTR : LOCALIZED_HREF_ATTR;
		if (tag.includes(marker)) return tag;
		if (!isForm) {
			const bare = tag.replace(QUOTED_RE, '""');
			if (DOWNLOAD_ATTR_RE.test(bare) || REL_EXTERNAL_RE.test(tag)) return tag;
		}
		return tag.replace(
			isForm ? ACTION_ATTR_RE : HREF_ATTR_RE,
			(match, attr: string, quote: string, value: string) => {
				if (value.startsWith('//')) return match;
				const { code: existing } = extractPathLocale(
					value.replace(/[?#].*$/, ''),
					config
				);
				if (existing) return match;
				const target = localizeHref(value, code, config);
				if (target === value) return match;
				return `${attr}${quote}${target}${quote} ${marker}=${quote}${value}${quote}`;
			}
		);
	});
}
