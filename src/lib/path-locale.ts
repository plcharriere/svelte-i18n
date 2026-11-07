import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

/**
 * Split a path-mode URL path into its locale and the same path without it: `/fr/about` →
 * `{ code: 'fr', rest: '/about' }`. Under `paths.base` the locale follows the base
 * (`/app/fr/about` → `/app/about`) and paths outside the base have no locale.
 */
export function extractPathLocale(
	pathname: string,
	config: ResolvedI18nConfig
): { code: LocaleCode | undefined; rest: string } {
	// Index-based (no regex, no intermediate strings): this runs for every request (reroute,
	// handle) and for every link the SSR rewrite and the client localize.
	const { base } = config;
	if (base && !isUnderBase(pathname, base)) return { code: undefined, rest: pathname };
	let start = base.length;
	while (pathname.charCodeAt(start) === 47) start++; // '/'
	const slash = pathname.indexOf('/', start);
	const end = slash === -1 ? pathname.length : slash;
	if (end === start) return { code: undefined, rest: pathname };
	const code = findCode(pathname.slice(start, end), config);
	if (!code) return { code: undefined, rest: pathname };
	let restStart = end;
	while (pathname.charCodeAt(restStart) === 47) restStart++;
	return { code, rest: base + '/' + pathname.slice(restStart) };
}

/** Whether `pathname` is `base` or below it (`/app`, `/app/x`; not `/apple`). */
export function isUnderBase(pathname: string, base: string): boolean {
	return (
		pathname.startsWith(base) &&
		(pathname.length === base.length || pathname.charCodeAt(base.length) === 47)
	);
}

/**
 * Whether a path-mode URL path ends with a slash the app chose (`trailingSlash: 'always'`), as
 * opposed to the one SvelteKit always gives the root (`/`, or `/app/` under `paths.base`).
 */
export function hasTrailingSlash(pathname: string, config: ResolvedI18nConfig): boolean {
	return pathname.endsWith('/') && pathname !== config.base + '/';
}

/**
 * Build the path-mode URL path for `rest` (a locale-free path) in `code`. The default locale is
 * unprefixed. A locale root is `/fr`, not `/fr/`, matching SvelteKit's default
 * `trailingSlash: 'never'` (which would 308 `/fr/` → `/fr`). Pass `trailingSlash: true` to get
 * `/fr/` instead, e.g. when mirroring a URL the server already served with a trailing slash.
 * Under `paths.base` the prefix goes after the base (`/app/about` → `/app/fr/about`), and paths
 * outside the base are not the app's: they are returned unchanged.
 */
export function localizePath(
	rest: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	trailingSlash = false
): string {
	if (code === config.defaultLocale) return rest || config.base + '/';
	return prefixPath(rest, code, config, trailingSlash);
}

/** `rest` with `code`'s prefix, the default locale's included (`/en/about`). See `localizePath`. */
export function prefixPath(
	rest: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	trailingSlash = false
): string {
	const { base } = config;
	if (base && !isUnderBase(rest, base)) return rest;
	const prefix = `${base}/${code}`;
	const after = base ? rest.slice(base.length) : rest;
	if (!after || after === '/') return trailingSlash ? `${prefix}/` : prefix;
	return prefix + after;
}

/** Split a root-relative href into its path and its `?query#hash` suffix. */
export function splitHref(href: string): [path: string, suffix: string] {
	const cut = href.search(/[?#]/);
	return cut === -1 ? [href, ''] : [href.slice(0, cut), href.slice(cut)];
}

/** Localize a locale-free, root-relative href (`/cart?x#y`), leaving its query and hash alone. */
export function localizeHref(
	href: string,
	code: LocaleCode,
	config: ResolvedI18nConfig
): string {
	const [path, suffix] = splitHref(href);
	return localizePath(path, code, config) + suffix;
}

/** Whether a `rel` attribute value contains the `external` token (`rel="noopener external"`), the
 *  SvelteKit signal for a link the router doesn't handle. Whole tokens only: not `no-external`. */
export function isExternalRel(rel: string | null): boolean {
	return rel !== null && /(?:^|\s)external(?:\s|$)/i.test(rel);
}

/** Marks an anchor whose href the library localized, holding the original (locale-free) href, so
 *  the client can re-localize it after a locale switch without touching explicit locale links. */
export const LOCALIZED_HREF_ATTR = 'data-i18n-href';
/** Same, for a `<form action>`. */
export const LOCALIZED_ACTION_ATTR = 'data-i18n-action';

/**
 * The one rule for localizing an `<a href>` / `<form action>`, shared by the SSR rewrite and the
 * client. `original` is the element's `data-i18n-*` marker (`null` when it has none: always, during
 * SSR). Returns the value to set and the marker to keep (`null` = none), or `undefined` when the
 * value isn't a root-relative app path and the element is left alone.
 * - A value we localized before (it matches its marker, with any locale prefix) is re-localized
 *   from the marker, so it follows locale switches.
 * - Any other value that already names a locale is an explicit link (a language switcher) and is
 *   kept, marker dropped.
 * - The default locale gets the unprefixed original and no marker.
 */
export function localizeLink(
	value: string,
	original: string | null,
	code: LocaleCode,
	config: ResolvedI18nConfig
): { value: string; original: string | null } | undefined {
	if (value.charCodeAt(0) !== 47 || value.charCodeAt(1) === 47) return undefined; // '/', not '//'
	const [path, suffix] = splitHref(value);
	if (config.base && !isUnderBase(path, config.base)) return undefined; // not the app's
	const existing = extractPathLocale(path, config).code;
	// Ours: the original localized for some locale, or reset to the original by hydration.
	if (original !== null && localizeHref(original, existing ?? config.defaultLocale, config) === value) {
		const target = localizeHref(original, code, config);
		return { value: target, original: target === original ? null : original };
	}
	if (existing) return { value, original: null };
	const target = localizePath(path, code, config) + suffix;
	return { value: target, original: target === value ? null : value };
}

// Case-insensitive code lookup per config (`/FR/about` → `fr`), built once. `lengths` rejects most
// non-locale segments (`page`, `about`) without lowercasing them.
type CodeIndex = { byLower: Map<string, LocaleCode>; lengths: Set<number> };
const codeIndexes = new WeakMap<ResolvedI18nConfig, CodeIndex>();

function findCode(
	candidate: string,
	config: ResolvedI18nConfig
): LocaleCode | undefined {
	let index = codeIndexes.get(config);
	if (!index) {
		index = {
			byLower: new Map(config.codes.map((c) => [c.toLowerCase(), c])),
			lengths: new Set(config.codes.map((c) => c.length))
		};
		codeIndexes.set(config, index);
	}
	if (!index.lengths.has(candidate.length)) return undefined;
	if (Object.hasOwn(config.locales, candidate)) return candidate;
	return index.byLower.get(candidate.toLowerCase());
}
