import type { RequestEvent } from '@sveltejs/kit';
import { extractPathLocale } from './path-locale.ts';
import { hasLocale } from './config.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

export function resolvePathLocale(
	url: URL,
	config: ResolvedI18nConfig
): LocaleCode {
	const { code } = extractPathLocale(url.pathname, config);
	return code ?? config.defaultLocale;
}

export function resolveCookieLocale(
	event: RequestEvent,
	config: ResolvedI18nConfig
): { code: LocaleCode; persist?: LocaleCode } {
	const queryLang = event.url.searchParams.get('lang');
	if (hasLocale(config, queryLang)) {
		return { code: queryLang, persist: queryLang };
	}
	const cookie = event.cookies.get(config.cookieName);
	if (hasLocale(config, cookie)) {
		return { code: cookie };
	}
	return { code: config.defaultLocale };
}

export function resolveDomainLocale(
	url: URL,
	config: ResolvedI18nConfig
): LocaleCode | null {
	return localeForHost(url.host, config);
}

/**
 * The locale a host maps to. Variants inherit `domains` from their parent, so a host can appear
 * in several locales' lists; the one that owns it is the matching locale whose parent does not
 * also match (e.g. `en` over an `en-GB` that inherited `en`'s domains), whatever the declaration
 * order.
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
	return null;
}

/** The first configured domain that actually resolves back to `code`, or `undefined` when the
 *  locale has none of its own (e.g. a variant whose inherited domains belong to its parent). */
export function domainForLocale(
	code: LocaleCode,
	config: ResolvedI18nConfig
): string | undefined {
	if (!hasLocale(config, code)) return undefined;
	return config.locales[code].domains.find((d) => localeForHost(d, config) === code);
}

export function resolveActiveLocale(
	event: RequestEvent,
	config: ResolvedI18nConfig
): { code: LocaleCode; persistCookie?: LocaleCode; rejected?: boolean } {
	if (config.mode === 'path') {
		return { code: resolvePathLocale(event.url, config) };
	}
	if (config.mode === 'cookie') {
		const res = resolveCookieLocale(event, config);
		return { code: res.code, persistCookie: res.persist };
	}
	const match = resolveDomainLocale(event.url, config);
	if (match) return { code: match };
	if (config.domainFallback === '404') {
		return { code: config.defaultLocale, rejected: true };
	}
	return { code: config.defaultLocale };
}
