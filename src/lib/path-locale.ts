import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

export function extractPathLocale(
	pathname: string,
	config: ResolvedI18nConfig
): { code: LocaleCode | undefined; rest: string } {
	const trimmed = pathname.replace(/^\/+/, '');
	const slash = trimmed.indexOf('/');
	const candidate = slash === -1 ? trimmed : trimmed.slice(0, slash);
	if (!candidate) return { code: undefined, rest: pathname };
	const code = findCode(candidate, config);
	if (!code) return { code: undefined, rest: pathname };
	const rest = '/' + trimmed.slice(candidate.length).replace(/^\/+/, '');
	return { code, rest };
}

/**
 * Build the path-mode URL path for `rest` (a locale-free path) in `code`. The default locale is
 * unprefixed. A locale root is `/fr`, not `/fr/`, matching SvelteKit's default
 * `trailingSlash: 'never'` (which would 308 `/fr/` → `/fr`). Pass `trailingSlash: true` to get
 * `/fr/` instead, e.g. when mirroring a URL the server already served with a trailing slash.
 */
export function localizePath(
	rest: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	trailingSlash = false
): string {
	if (code === config.defaultLocale) return rest || '/';
	const prefix = `/${code}`;
	if (!rest || rest === '/') return trailingSlash ? `${prefix}/` : prefix;
	return prefix + rest;
}

/** Localize a locale-free, root-relative href (`/cart?x#y`), leaving its query and hash alone. */
export function localizeHref(
	href: string,
	code: LocaleCode,
	config: ResolvedI18nConfig
): string {
	const cut = href.search(/[?#]/);
	const path = cut === -1 ? href : href.slice(0, cut);
	const suffix = cut === -1 ? '' : href.slice(cut);
	return localizePath(path, code, config) + suffix;
}

/** Marks an anchor whose href the library localized, holding the original (locale-free) href, so
 *  the client can re-localize it after a locale switch without touching explicit locale links. */
export const LOCALIZED_HREF_ATTR = 'data-i18n-href';
/** Same, for a `<form action>`. */
export const LOCALIZED_ACTION_ATTR = 'data-i18n-action';

function findCode(
	candidate: string,
	config: ResolvedI18nConfig
): LocaleCode | undefined {
	if (Object.hasOwn(config.locales, candidate)) return candidate;
	const lower = candidate.toLowerCase();
	for (const code of config.codes) {
		if (code.toLowerCase() === lower) return code;
	}
	return undefined;
}
