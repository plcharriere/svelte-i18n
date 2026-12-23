import type { BeforeNavigate } from '$app/navigation';
import {
	extractPathLocale,
	isExternalRel,
	isUnderBase,
	localizeHref,
	localizeLink,
	localizePath,
	LOCALIZED_ACTION_ATTR,
	LOCALIZED_FORMACTION_ATTR,
	LOCALIZED_HREF_ATTR
} from './path-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

// Path mode, in the browser: keep `<a href>`, `<form action>` and `formaction` pointing at the active
// locale.
// The SSR HTML arrives localized (ssr-rewrite.ts); this covers locale switches, links rendered
// after hydration, and hrefs Svelte updates. Links are localized in the DOM rather than at
// navigation time so that hover, copy-link, middle-click and SvelteKit's preloading all see the
// localized URL, and a click keeps its `data-sveltekit-*` options.

type LinkElement = Pick<Element, 'getAttribute' | 'setAttribute' | 'removeAttribute'>;

type LinkAttr = 'href' | 'action' | 'formaction';
const MARKERS: Record<LinkAttr, string> = {
	href: LOCALIZED_HREF_ATTR,
	action: LOCALIZED_ACTION_ATTR,
	formaction: LOCALIZED_FORMACTION_ATTR
};
const LINKS = 'a[href], form[action], button[formaction], input[formaction]';

// The localized value each element was given, to tell it from a link the app sets on it later.
const written = new WeakMap<LinkElement, string>();

/** The localized value `el` carries for its marker `original`: ours, or, for an element the server
 *  rendered, the one for the page's locale (the first pass runs before any switch). */
const writtenValue = (
	el: LinkElement,
	original: string,
	current: LocaleCode,
	config: ResolvedI18nConfig
) => written.get(el) ?? localizeHref(original, current, config);

/** Localize every link and form in `root`. */
export function rewriteLinks(
	root: ParentNode,
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	for (const el of root.querySelectorAll(LINKS)) {
		rewriteElement(el, current, config);
	}
}

function rewriteElement(el: Element, current: LocaleCode, config: ResolvedI18nConfig): void {
	// `localName`, not `tagName`: SVG `<a>` elements are links too.
	if (el.localName === 'a') rewriteAnchor(el, current, config);
	else if (el.localName === 'form') rewriteLink(el, 'action', current, config);
	else if (el.localName === 'button' || el.localName === 'input') {
		rewriteLink(el, 'formaction', current, config);
	}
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
		// Discard the attribute mutations our own setAttribute/removeAttribute calls just queued.
		observer.takeRecords();
	});
	// Our own setAttribute calls come back as records too; they're no-ops the second time.
	observer.observe(root, {
		subtree: true,
		childList: true,
		attributes: true,
		attributeFilter: ['href', 'action', 'formaction', 'download', 'rel']
	});
	return () => observer.disconnect();
}

/**
 * Localize an anchor for the active locale (see `rewriteLink`). Anchors with `download` or
 * `rel="external"` point at files or other apps that no locale prefix serves, so they're skipped
 * (and restored to their original href if we localized them before those attributes were added).
 * @internal exported for tests
 */
export function rewriteAnchor(
	a: LinkElement,
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	if (a.getAttribute('download') !== null || isExternalRel(a.getAttribute('rel'))) {
		restoreLink(a, 'href', current, config);
		return;
	}
	rewriteLink(a, 'href', current, config);
}

/** If an element was localized by us, restore its original value and drop the marker. */
function restoreLink(
	el: LinkElement,
	attr: LinkAttr,
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	const marker = MARKERS[attr];
	const original = el.getAttribute(marker);
	if (original === null) return;
	if (el.getAttribute(attr) === writtenValue(el, original, current, config)) {
		el.setAttribute(attr, original);
	}
	el.removeAttribute(marker);
}

/** Apply `localizeLink` to an element's `href` / `action`, keeping its `data-i18n-*` marker in step. */
function rewriteLink(
	el: LinkElement,
	attr: LinkAttr,
	current: LocaleCode,
	config: ResolvedI18nConfig
): void {
	const marker = MARKERS[attr];
	const value = el.getAttribute(attr);
	const original = el.getAttribute(marker);
	if (value === null) {
		if (original !== null) el.removeAttribute(marker);
		return;
	}
	const ours = original === null ? undefined : writtenValue(el, original, current, config);
	const next = localizeLink(value, original, current, config, ours);
	if (!next) {
		if (original !== null) el.removeAttribute(marker);
		return;
	}
	if (next.value !== value) el.setAttribute(attr, next.value);
	if (next.original === null) {
		if (original !== null) el.removeAttribute(marker);
	} else {
		written.set(el, next.value);
		if (next.original !== original) el.setAttribute(marker, next.original);
	}
}

/**
 * Where an unprefixed `goto('/x')` should go instead, to stay in the active locale, or
 * `undefined` to let the navigation through. It's re-issued without its options (see
 * `localizeHref`). Other navigations go through as they are, shallow ones included (they only
 * change history state):
 * - Links are already localized in the DOM, so an unprefixed one is meant that way, such as a
 *   language switcher's `<a href>` to the default locale's URL.
 * - Back/forward follows the history entry: re-prefixing would cancel the pop and push a new entry,
 *   trapping the user in the current locale.
 * @internal exported for tests
 */
export function localizedNavigationTarget(
	nav: { type: BeforeNavigate['type']; to: { url: URL } | null; shallow?: boolean },
	active: LocaleCode,
	config: ResolvedI18nConfig
): string | undefined {
	if (config.mode !== 'path' || nav.type !== 'goto' || nav.shallow || !nav.to) return undefined;
	if (active === config.defaultLocale) return undefined;
	if (typeof window !== 'undefined' && nav.to.url.origin !== window.location.origin) {
		return undefined;
	}
	const { pathname, search, hash } = nav.to.url;
	if (config.base && !isUnderBase(pathname, config.base)) return undefined; // not the app's
	if (extractPathLocale(pathname, config).code) return undefined;
	return `${localizePath(pathname, active, config)}${search}${hash}`;
}
