import { goto, refreshAll } from '$app/navigation';
import { getCookieBroadcastChannel } from './broadcast.ts';
import { getCurrentConfig, hasLocale } from './config.ts';
import { suspendInterception } from './intercept.ts';
import { setLoadingLocale } from './loading.svelte.ts';
import {
	dotResolver,
	extractPathLocale,
	hasTrailingSlash,
	isUnderBase,
	localizePath,
	prefixPath,
	splitHref
} from './path-locale.ts';
import { domainForLocale, localeForHost } from './resolver.ts';
import { getActiveLocale, getCurrentHost, getRequestPath } from './active-locale.ts';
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
 * Use it where nothing else localizes for you: links to another locale, `window.open()`, `fetch()`,
 * links in emails or copied to the clipboard.
 * Under `paths.base`, `href` includes the base, as for `goto` and `<a href>`:
 * `localizeHref(resolve('/x'))` is `/app/fr/x`; a path outside the base is returned as-is.
 * On the server, `resolve('/x')` is relative to the page (`../x`): it's resolved from there first.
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
	const page = href.charCodeAt(0) === 46 ? getRequestPath() : undefined; // '.'
	if (page !== undefined) href = dotResolver(page)(href) ?? href;
	if (href.charCodeAt(0) !== 47 || href.charCodeAt(1) === 47) return href; // '/', not '//'
	const [path, suffix] = splitHref(href);
	if (config.base && !isUnderBase(path, config.base)) return href;
	if (config.mode === 'path') {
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
	const host = domainForLocale(code, config, getCurrentHost());
	return host ? `//${host}${href}` : href;
}

// Bumped by every setLocale() so an earlier, slower switch can't end a later one's loading state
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
			// The active locale follows the page data this navigation brings, wherever it lands
			// (goto() also settles when the navigation was superseded or redirected).
			const release = suspendInterception();
			try {
				// `reset: false`: same page, other language, so keep the scroll position and focus.
				await goto(target, { refreshAll: true, reset: false });
			} finally {
				release();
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
			// The same cookie the handle sets, with the `Secure` SvelteKit adds to it over https.
			const { path, domain, sameSite, maxAge } = config.cookieOptions;
			document.cookie =
				`${config.cookieName}=${encodeURIComponent(code)}; path=${path}; max-age=${maxAge}; SameSite=${sameSite}` +
				(domain ? `; domain=${domain}` : '') +
				(window.location.protocol === 'https:' ? '; Secure' : '');
			// The active locale changes when the invalidated page data lands, together with its
			// dictionaries. Switching earlier would render every t() against a missing dictionary
			// (fallback text, warnings, or a throw in strict mode) until then.
			getCookieBroadcastChannel()?.postMessage(code);

			const url = new URL(window.location.href);
			if (url.searchParams.has('lang')) {
				url.searchParams.delete('lang');
				await goto(url.pathname + url.search + url.hash, {
					replace: true,
					refreshAll: true,
					reset: false
				});
			} else {
				await refreshAll();
			}
		} finally {
			if (token === switchToken) setLoadingLocale(undefined);
		}
		return;
	}

	if (config.mode === 'domain') {
		// The first domain that resolves back to `code` — a variant's inherited domains belong to
		// its parent, and navigating there would land on the parent locale.
		const domain = domainForLocale(code, config, getCurrentHost());
		if (!domain) {
			warn(
				'no-domain-mapping',
				`Locale "${code}" has no configured domain; setLocale is a no-op.`
			);
			return;
		}
		if (typeof window === 'undefined') return;
		// Already on one of the locale's domains: nothing to switch, and no reason to reload.
		if (localeForHost(window.location.host, config) === code) return;
		setLoadingLocale(code);
		// The page unloads here. If the browser later brings it back from its back/forward cache,
		// it comes back as it was left: still loading.
		window.addEventListener(
			'pageshow',
			(event) => {
				if (event.persisted) setLoadingLocale(undefined);
			},
			{ once: true }
		);
		const target = new URL(window.location.href);
		target.port = ''; // setting a host without a port would keep the current one
		target.host = domain;
		window.location.href = target.toString();
	}
}
