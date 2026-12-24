import type { RequestEvent } from '@sveltejs/kit';
import { localeFromHeader } from './accept-language.ts';
import { extractPathLocale } from './path-locale.ts';
import { hasLocale } from './config.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

export function resolvePathLocale(
	event: RequestEvent,
	config: ResolvedI18nConfig
): LocaleCode {
	const { code } = extractPathLocale(event.url.pathname, config);
	return code ?? remoteCallerLocale(event, config) ?? config.defaultLocale;
}

/**
 * Path mode: the locale of the page that called a remote function, when the request's own URL
 * doesn't tell. SvelteKit sends the page's path with a `command` or `form` call (it becomes
 * `event.url`), but not with a `query`, whose URL is the endpoint's (`/_app/remote/…`). The browser
 * still names the page in `Referer`.
 */
function remoteCallerLocale(
	event: RequestEvent,
	config: ResolvedI18nConfig
): LocaleCode | undefined {
	if (!event.isRemoteRequest) return undefined;
	const referer = event.request.headers.get('referer');
	if (!referer) return undefined;
	try {
		return extractPathLocale(new URL(referer).pathname, config).code;
	} catch {
		return undefined; // not a URL
	}
}

/** `asked`: the `?lang=` of the page whose load makes this request, when the cookie doesn't hold it. */
export function resolveCookieLocale(
	event: RequestEvent,
	config: ResolvedI18nConfig,
	asked?: LocaleCode
): { code: LocaleCode; persist?: LocaleCode } {
	const queryLang = queryParam(event.url, 'lang');
	if (hasLocale(config, queryLang)) {
		return { code: queryLang, persist: queryLang };
	}
	if (asked) return { code: asked };
	const cookie = event.cookies.get(config.cookieName);
	if (hasLocale(config, cookie)) {
		return { code: cookie };
	}
	// No choice yet. The guess isn't persisted: the cookie holds what the visitor chose, and until
	// then the site follows their browser.
	const detected = config.detectLocale
		? localeFromHeader(event.request.headers.get('accept-language'), config)
		: undefined;
	return { code: detected ?? config.defaultLocale };
}

/** A query parameter of the request, or `null` while prerendering: a prerendered page has no
 *  query, and SvelteKit makes `url.searchParams` throw there. */
export function queryParam(url: URL, name: string): string | null {
	try {
		return url.searchParams.get(name);
	} catch {
		return null;
	}
}

export function resolveDomainLocale(
	url: URL,
	config: ResolvedI18nConfig
): LocaleCode | null {
	return localeForHost(url.host, config);
}

// Domain mode on one's own machine, where the real domains can't be used: `fr.localhost:5173`.
const LOCALHOST_RE = /^(?:(.+)\.)?localhost(:\d+)?$/;

/**
 * The locale a host maps to. Variants inherit `domains` from their parent, so a host can appear
 * in several locales' lists; the one that owns it is the matching locale whose parent does not
 * also match (e.g. `en` over an `en-GB` that inherited `en`'s domains), whatever the declaration
 * order. A `<code>.localhost` nobody declares is that locale's.
 */
export function localeForHost(
	host: string,
	config: ResolvedI18nConfig
): LocaleCode | null {
	const h = host.toLowerCase();
	const matches = (code: LocaleCode | undefined) =>
		hasLocale(config, code) && config.locales[code].domains.some((d) => d.toLowerCase() === h);
	for (const code of config.codes) {
		if (!matches(code)) continue;
		if (matches(config.locales[code].parent)) continue;
		return code;
	}
	for (const code of config.codes) {
		if (matches(code)) return code;
	}
	const name = LOCALHOST_RE.exec(h)?.[1];
	return config.codes.find((code) => code.toLowerCase() === name) ?? null;
}

/**
 * The first configured domain that actually resolves back to `code`, or `undefined` when the
 * locale has none of its own (e.g. a variant whose inherited domains belong to its parent). From a
 * `localhost` page (`from`), it's the locale's own `localhost` one: a switch must not leave the
 * developer's machine for the real site.
 */
export function domainForLocale(
	code: LocaleCode,
	config: ResolvedI18nConfig,
	from?: string
): string | undefined {
	if (!hasLocale(config, code)) return undefined;
	const own = config.locales[code].domains.filter((d) => localeForHost(d, config) === code);
	const local = own.length > 0 && from ? LOCALHOST_RE.exec(from.toLowerCase()) : null;
	if (!local) return own[0];
	const [, , port = ''] = local;
	const declared = own.find((d) => {
		const m = LOCALHOST_RE.exec(d);
		return m && (m[2] ?? '') === port;
	});
	return declared ?? `${code.toLowerCase()}.localhost${port}`;
}

export function resolveActiveLocale(
	event: RequestEvent,
	config: ResolvedI18nConfig,
	asked?: LocaleCode
): { code: LocaleCode; persistCookie?: LocaleCode; rejected?: boolean } {
	if (config.mode === 'path') {
		return { code: resolvePathLocale(event, config) };
	}
	if (config.mode === 'cookie') {
		const res = resolveCookieLocale(event, config, asked);
		return { code: res.code, persistCookie: res.persist };
	}
	const match = resolveDomainLocale(event.url, config);
	if (match) return { code: match };
	if (config.domainFallback === '404') {
		return { code: config.defaultLocale, rejected: true };
	}
	return { code: config.defaultLocale };
}
