import { goto, invalidateAll } from '$app/navigation';
import { getCookieBroadcastChannel } from './broadcast.ts';
import { getCurrentConfig, hasLocale } from './config.ts';
import { setActiveCode } from './client.svelte.ts';
import { suspendInterception } from './intercept.ts';
import { setLoadingLocale } from './loading.svelte.ts';
import { extractPathLocale, localizePath } from './path-locale.ts';
import { domainForLocale } from './resolver.ts';
import { getActiveLocale } from './active-locale.ts';
import { warn } from './warnings.ts';
import type { LocaleCode, LocaleInfo } from './types.ts';

export function getCurrentLocale(): LocaleInfo {
	const config = getCurrentConfig();
	const active = getActiveLocale();
	const def = config.locales[hasLocale(config, active) ? active : config.defaultLocale];
	return {
		code: def.code,
		label: def.label,
		nativeLabel: def.nativeLabel,
		rtl: def.rtl
	};
}

export function getDefaultLocale(): LocaleInfo {
	const config = getCurrentConfig();
	const def = config.locales[config.defaultLocale];
	return {
		code: def.code,
		label: def.label,
		nativeLabel: def.nativeLabel,
		rtl: def.rtl
	};
}

export function getLocales(): LocaleInfo[] {
	const config = getCurrentConfig();
	return config.codes.map((code) => {
		const def = config.locales[code];
		return {
			code: def.code,
			label: def.label,
			nativeLabel: def.nativeLabel,
			rtl: def.rtl
		};
	});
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
			const trailingSlash = current.length > 1 && current.endsWith('/');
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
