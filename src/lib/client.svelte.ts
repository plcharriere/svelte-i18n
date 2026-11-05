import { beforeNavigate, goto, invalidateAll } from '$app/navigation';
import { setClientLocaleAccessor } from './active-locale.ts';
import { getCookieBroadcastChannel } from './broadcast.ts';
import { primeDictionary } from './dictionary.ts';
import {
	extractPathLocale,
	localizeHref,
	localizePath,
	LOCALIZED_ACTION_ATTR,
	LOCALIZED_HREF_ATTR
} from './path-locale.ts';
import { hasLocale, peekCurrentConfig, setClientTenantConfig } from './config.ts';
import { isInterceptionSuspended } from './intercept.ts';
import { bumpTranslationRevision } from './t.svelte.ts';
import type { BeforeNavigate } from '@sveltejs/kit';
import type {
	Dictionary,
	I18nPageData,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';

let code = $state<LocaleCode | undefined>(undefined);

if (typeof window !== 'undefined') {
	setClientLocaleAccessor(() => code);

	if (import.meta.hot) {
		import.meta.hot.on('svelte-i18n:locale-changed', (payload: unknown) => {
			const { code: c, dict } = (payload ?? {}) as {
				code?: LocaleCode;
				dict?: Dictionary;
			};
			if (!c || !dict) return;
			const config = peekCurrentConfig();
			if (!config || !hasLocale(config, c)) {
				// Not a locale file (a helper under the locales dir that locale files import): the
				// server dropped its dictionary cache, so refetch page data and re-render.
				invalidateAll().then(bumpTranslationRevision);
				return;
			}
			primeDictionary(c, dict);
			bumpTranslationRevision();
		});
		import.meta.hot.on('svelte-i18n:manifest-changed', () => {
			invalidateAll().then(bumpTranslationRevision);
		});
	}
}

export function setActiveCode(value: LocaleCode): void {
	code = value;
}

function getActiveCode(): LocaleCode {
	const c = code ?? peekCurrentConfig()?.defaultLocale;
	if (!c) {
		throw new Error(
			'[svelte-i18n] Active locale requested before createI18n() was called.'
		);
	}
	return c;
}

function primeChain(data: I18nPageData): void {
	if (!data.dictionaries) return;
	for (const [c, dict] of Object.entries(data.dictionaries)) {
		primeDictionary(c, dict as Dictionary);
	}
}

export function setupI18n(
	source: I18nPageData | (() => I18nPageData)
): void {
	const read = typeof source === 'function' ? source : () => source;
	if (typeof window === 'undefined') return;

	const initial = read();
	// Adopt the tenant config BEFORE priming, so the dictionaries land in the tenant config's cache
	// (the dictionary cache is keyed by the active config object). Cleared when a page ships none.
	setClientTenantConfig(initial.clientConfig);
	if (code === undefined) code = initial.locale;
	primeChain(initial);

	const data = $derived(read());

	$effect.pre(() => {
		setClientTenantConfig(data.clientConfig);
		primeChain(data);
		if (code !== data.locale) code = data.locale;
	});

	$effect(() => {
		if (typeof document === 'undefined') return;
		document.documentElement.lang = data.locale;
		document.documentElement.dir = data.rtl ? 'rtl' : 'ltr';

		const config = peekCurrentConfig();
		if (config?.mode === 'path') rewriteLinks(data.locale, config);
	});

	beforeNavigate((nav) => {
		if (isInterceptionSuspended()) return;
		const config = peekCurrentConfig();
		if (!config) return;
		const target = localizedNavigationTarget(nav, getActiveCode(), config);
		if (!target) return;
		nav.cancel();
		goto(target);
	});

	const channel = getCookieBroadcastChannel();
	if (channel) {
		const onMessage = (e: MessageEvent) => {
			const config = peekCurrentConfig();
			if (!config || config.mode !== 'cookie') return;
			if (!hasLocale(config, e.data)) return;
			if (e.data === code) return;
			// A `?lang=` in this tab's URL would re-persist its locale on the refetch and undo the
			// other tab's switch, so drop it (as setLocale does in the tab that switched).
			const url = new URL(window.location.href);
			if (url.searchParams.has('lang')) {
				url.searchParams.delete('lang');
				goto(url.pathname + url.search + url.hash, {
					replaceState: true,
					invalidateAll: true,
					noScroll: true,
					keepFocus: true
				});
			} else {
				invalidateAll();
			}
		};
		channel.addEventListener('message', onMessage);
		$effect(() => () => channel.removeEventListener('message', onMessage));
	}
}

/**
 * Path mode: where an unprefixed same-origin navigation should go instead, to stay in the active
 * locale — or `undefined` to let it through.
 * - Back/forward (`popstate`) goes through: the URL is the source of truth, so the locale follows
 *   the history entry; re-prefixing would cancel the pop and push a new entry, trapping the user
 *   in the current locale.
 * - Full-page navigations (`willUnload`: `rel="external"`, `data-sveltekit-reload`) go through:
 *   they leave the router, often for a static file or another app that no locale prefix serves;
 *   app links among them were already localized in the HTML.
 * @internal exported for tests
 */
export function localizedNavigationTarget(
	nav: Pick<BeforeNavigate, 'type' | 'to' | 'willUnload'>,
	active: LocaleCode,
	config: ResolvedI18nConfig
): string | undefined {
	if (config.mode !== 'path' || !nav.to || nav.type === 'popstate' || nav.willUnload) {
		return undefined;
	}
	if (typeof window !== 'undefined' && nav.to.url.origin !== window.location.origin) {
		return undefined;
	}
	const { pathname, search, hash } = nav.to.url;
	if (extractPathLocale(pathname, config).code) return undefined;
	if (active === config.defaultLocale) return undefined;
	return `${localizePath(pathname, active, config)}${search}${hash}`;
}

function rewriteLinks(
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
		rewriteAnchor(a, current, config);
	}
	for (const form of document.querySelectorAll<HTMLFormElement>('form[action]')) {
		rewriteLink(form, 'action', current, config);
	}
}

type LinkElement = Pick<Element, 'getAttribute' | 'setAttribute' | 'removeAttribute'>;

/**
 * Localize an anchor for the active locale (see `rewriteLink`). Anchors with `download` or
 * `rel="external"` point at files or other apps that no locale prefix serves, so they're skipped.
 * @internal exported for tests
 */
export function rewriteAnchor(
	a: LinkElement,
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	if (a.getAttribute('download') !== null) return;
	if (/(^|\s)external(\s|$)/i.test(a.getAttribute('rel') ?? '')) return;
	rewriteLink(a, 'href', current, config);
}

function splitHref(href: string): [path: string, suffix: string] {
	const cut = href.search(/[?#]/);
	return cut === -1 ? [href, ''] : [href.slice(0, cut), href.slice(cut)];
}

/**
 * Localize a root-relative `href` / `action` for the active locale. Values the library localized
 * (here or during SSR) carry their original in `data-i18n-href` / `data-i18n-action`, so they can
 * be re-localized after a locale switch; a value that already points at a locale (`/fr/about` in a
 * language switcher) and isn't one of ours is an explicit link and is left alone.
 */
function rewriteLink(
	a: LinkElement,
	attr: 'href' | 'action',
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	const marker = attr === 'href' ? LOCALIZED_HREF_ATTR : LOCALIZED_ACTION_ATTR;
	const href = a.getAttribute(attr);
	if (!href || !href.startsWith('/') || href.startsWith('//')) return;
	const original = a.getAttribute(marker);
	const [path, suffix] = splitHref(href);
	const { code, rest } = extractPathLocale(path, config);

	let source: string;
	if (original !== null && (code ? rest + suffix : href) === original) {
		// Ours, possibly localized for another locale (or reset to the original by hydration).
		source = original;
	} else if (code) {
		// An explicit locale link — and if it carried our marker, its value was replaced since.
		if (original !== null) a.removeAttribute(marker);
		return;
	} else {
		source = href;
	}

	const target = localizeHref(source, current, config);
	if (href !== target) a.setAttribute(attr, target);
	if (target === source) {
		// Default locale: the value is back to its original, nothing left to track.
		if (original !== null) a.removeAttribute(marker);
	} else if (original !== source) {
		a.setAttribute(marker, source);
	}
}
