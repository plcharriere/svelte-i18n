import type { BeforeNavigate } from '@sveltejs/kit';
import {
	extractPathLocale,
	isExternalRel,
	isUnderBase,
	localizeLink,
	localizePath,
	LOCALIZED_ACTION_ATTR,
	LOCALIZED_HREF_ATTR
} from './path-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

// Path mode, in the browser: keep `<a href>` and `<form action>` pointing at the active locale.
// The SSR HTML arrives localized (ssr-rewrite.ts); this covers locale switches, links rendered
// after hydration, and hrefs Svelte updates. Links are localized in the DOM rather than at
// navigation time so that hover, copy-link, middle-click and SvelteKit's preloading all see the
// localized URL, and a click keeps its `data-sveltekit-*` options.

type LinkElement = Pick<Element, 'getAttribute' | 'setAttribute' | 'removeAttribute'>;

/** Localize every link and form in `root`. */
export function rewriteLinks(
	root: ParentNode,
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	for (const el of root.querySelectorAll('a[href], form[action]')) {
		rewriteElement(el, current, config);
	}
}

function rewriteElement(el: Element, current: LocaleCode, config: ResolvedI18nConfig): void {
	// `localName`, not `tagName`: SVG `<a>` elements are links too.
	if (el.localName === 'a') rewriteAnchor(el, current, config);
	else if (el.localName === 'form') rewriteLink(el, 'action', current, config);
}

/**
 * Localize links as they appear or change: elements added under `root`, and `href`/`action`
 * attributes Svelte sets (including the ones hydration resets). Returns the disconnect function.
 */
export function observeLinks(
	root: Node,
	current: () => LocaleCode,
	config: ResolvedI18nConfig
): () => void {
	const observer = new MutationObserver((records) => {
		const code = current();
		for (const record of records) {
			if (record.type === 'attributes') {
				rewriteElement(record.target as Element, code, config);
				continue;
			}
			for (const node of record.addedNodes) {
				if (node.nodeType !== 1) continue; // elements only
				rewriteElement(node as Element, code, config);
				if ((node as Element).firstElementChild) rewriteLinks(node as Element, code, config);
			}
		}
	});
	// Our own setAttribute calls come back as records too; they're no-ops the second time.
	observer.observe(root, {
		subtree: true,
		childList: true,
		attributes: true,
		attributeFilter: ['href', 'action']
	});
	return () => observer.disconnect();
}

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
	if (isExternalRel(a.getAttribute('rel'))) return;
	rewriteLink(a, 'href', current, config);
}

/** Apply `localizeLink` to an element's `href` / `action`, keeping its `data-i18n-*` marker in step. */
function rewriteLink(
	el: LinkElement,
	attr: 'href' | 'action',
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	const value = el.getAttribute(attr);
	if (value === null) return;
	const marker = attr === 'href' ? LOCALIZED_HREF_ATTR : LOCALIZED_ACTION_ATTR;
	const original = el.getAttribute(marker);
	const next = localizeLink(value, original, current, config);
	if (!next) return;
	if (next.value !== value) el.setAttribute(attr, next.value);
	if (next.original === null) {
		if (original !== null) el.removeAttribute(marker);
	} else if (next.original !== original) {
		el.setAttribute(marker, next.original);
	}
}

/**
 * Where an unprefixed same-origin navigation should go instead, to stay in the active locale — or
 * `undefined` to let it through. Links are already localized in the DOM, so this mostly catches
 * `goto('/x')`, which is re-issued without its options (see `localizeHref`).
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
	if (config.base && !isUnderBase(pathname, config.base)) return undefined; // not the app's
	if (extractPathLocale(pathname, config).code) return undefined;
	if (active === config.defaultLocale) return undefined;
	return `${localizePath(pathname, active, config)}${search}${hash}`;
}
