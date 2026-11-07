import { goto, invalidateAll } from '$app/navigation';
import { getCookieBroadcastChannel } from './broadcast.ts';
import { getCurrentConfig, hasLocale } from './config.ts';
import { setActiveCode } from './client.svelte.ts';
import { suspendInterception } from './intercept.ts';
import { setLoadingLocale } from './loading.svelte.ts';
import {
	extractPathLocale,
	hasTrailingSlash,
	localizePath,
	prefixPath,
	splitHref
} from './path-locale.ts';
import { domainForLocale } from './resolver.ts';
import { getActiveLocale } from './active-locale.ts';
import { warn } from './warnings.ts';
import type { LocaleCode, LocaleInfo, ResolvedLocaleDefinition } from './types.ts';

function toInfo({ code, label, nativeLabel, rtl }: ResolvedLocaleDefinition): LocaleInfo {
	return { code, label, nativeLabel, rtl };
}

export function getCurrentLocale(): LocaleInfo {
	const config = getCurrentConfig();
	const active = getActiveLocale();
	return toInfo(config.locales[hasLocale(config, active) ? active : config.defaultLocale]);
}

export function getDefaultLocale(): LocaleInfo {
	const config = getCurrentConfig();
	return toInfo(config.locales[config.defaultLocale]);
}

export function getLocales(): LocaleInfo[] {
	const config = getCurrentConfig();
	return config.codes.map((code) => toInfo(config.locales[code]));
}

/**
 * The URL of `href`, a root-relative app path (`/about?x#y`), in `locale` (default: the active
 * one). Other hrefs (absolute, protocol-relative, relative) are returned as-is.
 * - path mode: `/fr/about`; a locale prefix already in `href` is replaced. From another locale, the
 *   default locale's URL names it (`/en/about`, which redirects to `/about`): its unprefixed URL
 *   would look like a link the library still has to localize.
 * - cookie mode: `href` for the active locale, else `href` with `?lang=fr`, which switches to it.
 * - domain mode: `href` for the active locale, else `//fr.example.com/about` (or `href` when the
 *   locale has no domain of its own).
 * Use it where the library can't localize for you without loss: `goto(localizeHref('/x'), opts)`
 * keeps `opts`, `window.open()`, links in emails or copied to the clipboard.
 * Under `paths.base`, `href` includes the base, as for `goto` and `<a href>`:
 * `localizeHref(resolve('/x'))` is `/app/fr/x`; a path outside the base is returned as-is.
 */
export function localizeHref(href: string, locale?: LocaleCode): string {
	const config = getCurrentConfig();
	const current = getActiveLocale();
	const active = hasLocale(config, current) ? current : config.defaultLocale;
	const code = locale ?? active;
	if (!hasLocale(config, code)) {
		warn('unknown-locale', `localizeHref called with unknown code "${code}".`);
		return href;
	}
	if (href.charCodeAt(0) !== 47 || href.charCodeAt(1) === 47) return href; // '/', not '//'
	if (config.mode === 'path') {
		const [path, suffix] = splitHref(href);
		const { rest } = extractPathLocale(path, config);
		const named = code === config.defaultLocale && code !== active && config.defaultLocalePath !== '404';
		return (named ? prefixPath(rest, code, config) : localizePath(rest, code, config)) + suffix;
	}
	if (config.mode === 'cookie') {
		const url = new URL(href, 'http://localhost');
		if (code !== active) url.searchParams.set('lang', code);
		else if (url.searchParams.has('lang')) url.searchParams.delete('lang'); // would switch away
		else return href;
		return url.pathname + url.search + url.hash;
	}
	if (code === active) return href;
	const host = domainForLocale(code, config);
	return host ? `//${host}${href}` : href;
}

// Bumped by every setLocale() so an earlier, slower switch can't overwrite a later one's state
// when its navigation finally settles.
let switchToken = 0;

export async function setLocale(code: LocaleCode): Promise<void> {
	const config = getCurrentConfig();
	if (!hasLocale(config, code)) {
		warn('unknown-locale', `setLocale called with unknown code "${code}".`);
		return;
	}

	if (config.mode === 'path') {
		if (typeof window === 'undefined') return;
		const token = ++switchToken;
		setLoadingLocale(code);
		try {
			const current = window.location.pathname;
			const { rest } = extractPathLocale(current, config);
			// Keep a locale root's trailing slash if the current URL has one (`trailingSlash: 'always'`).
			const trailingSlash = hasTrailingSlash(current, config);
			const target = `${localizePath(rest, code, config, trailingSlash)}${window.location.search}${window.location.hash}`;
			const release = suspendInterception();
			try {
				await goto(target, { invalidateAll: true });
			} finally {
				release();
			}
			// goto() also settles when the navigation was superseded or redirected, so adopt the
			// locale of wherever we actually are — and only if no later switch has started.
			if (token === switchToken) {
				const landed = extractPathLocale(window.location.pathname, config).code;
				setActiveCode(landed ?? config.defaultLocale);
			}
		} finally {
			if (token === switchToken) setLoadingLocale(undefined);
		}
		return;
	}

	if (config.mode === 'cookie') {
		if (typeof window === 'undefined') return;
		const token = ++switchToken;
		setLoadingLocale(code);
		try {
			document.cookie = `${config.cookieName}=${encodeURIComponent(
				code
			)}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
			// No setActiveCode() here: the new locale's dictionaries only arrive with the
			// invalidated page data, and <I18n /> adopts its locale then. Switching earlier would
			// render every t() against a missing dictionary (fallback text, warnings, or a throw
			// in strict mode) until the data lands.
			getCookieBroadcastChannel()?.postMessage(code);

			const url = new URL(window.location.href);
			if (url.searchParams.has('lang')) {
				url.searchParams.delete('lang');
				await goto(url.pathname + url.search + url.hash, {
					replaceState: true,
					invalidateAll: true
				});
			} else {
				await invalidateAll();
			}
		} finally {
			if (token === switchToken) setLoadingLocale(undefined);
		}
		return;
	}

	if (config.mode === 'domain') {
		// The first domain that resolves back to `code` — a variant's inherited domains belong to
		// its parent, and navigating there would land on the parent locale.
		const domain = domainForLocale(code, config);
		if (!domain) {
			warn(
				'no-domain-mapping',
				`Locale "${code}" has no configured domain; setLocale is a no-op.`
			);
			return;
		}
		if (typeof window === 'undefined') return;
		setLoadingLocale(code);
		const target = new URL(window.location.href);
		target.host = domain;
		window.location.href = target.toString();
	}
}
