import { goto, refreshAll } from '$app/navigation';
import { navigating, page } from '$app/state';
import { untrack } from 'svelte';
import { getCookieBroadcastChannel } from './broadcast.ts';
import { hasLocale, peekCurrentConfig } from './config.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

/** Whether the page is the 404 of a URL no route matches. SvelteKit can only load such a page from
 *  the server: its goto() throws there, and its refreshAll() does nothing. */
export const hasNoRoute = (): boolean => untrack(() => page.route.id === null);

/** The same cookie the handle sets, with the `Secure` SvelteKit adds to it over https. */
export function writeLocaleCookie(code: LocaleCode, config: ResolvedI18nConfig): void {
	const { path, domain, sameSite, maxAge } = config.cookieOptions;
	document.cookie =
		`${config.cookieName}=${encodeURIComponent(code)}; path=${path}; max-age=${maxAge}; SameSite=${sameSite}` +
		(domain ? `; domain=${domain}` : '') +
		(window.location.protocol === 'https:' ? '; Secure' : '');
}

/** Wait for the page on its way, if any. It can redirect, or give way to another one. */
async function pageArrived(): Promise<void> {
	const pending = () => untrack(() => navigating.complete);
	for (let last, next = pending(); next && next !== last; next = pending()) {
		last = next;
		await next.catch(() => {});
	}
}

/** Cookie mode: get the page again once the cookie has changed. A `?lang=` in its URL would win over
 *  the cookie, so it goes. */
export async function refetchPage(): Promise<void> {
	// A page on its way was asked for with the old cookie, and would replace the one refetched here.
	await pageArrived();
	const url = new URL(window.location.href);
	const named = url.searchParams.has('lang');
	url.searchParams.delete('lang');
	if (hasNoRoute()) {
		if (named) window.location.replace(url.href);
		else window.location.reload();
		return new Promise(() => {}); // the page is on its way out
	}
	if (!named) return refreshAll();
	await goto(url.pathname + url.search + url.hash, { replace: true, refreshAll: true, reset: false });
}

/**
 * Cookie mode, in an effect: following a link with a `?lang=` saves that locale. The server can't do
 * it, as it does for a page load: SvelteKit asks for the same data when a link is only hovered. This
 * runs once a navigation has started, and before a page that redirects asks for the next one.
 */
export function saveFollowedLocale(current: () => LocaleCode | undefined): void {
	const config = peekCurrentConfig();
	const to = navigating.to;
	if (config?.mode !== 'cookie' || !to?.route.id) return; // no route: a page load
	const code = to.url.searchParams.get('lang');
	if (!hasLocale(config, code)) return;
	writeLocaleCookie(code, config);
	// SvelteKit only runs the loads that read something the navigation changed. The others can hold
	// texts of the old locale, and all of them do if the page redirects back to this one.
	if (code !== untrack(current)) pageArrived().then(() => refreshAll());
}

/**
 * Cookie mode with `syncTabs`: when another tab switches locale (setLocale posts the new code), the
 * cookie is already updated, so refetch this tab's page data. Returns the cleanup function.
 */
export function listenForTabSwitches(current: () => LocaleCode | undefined): () => void {
	const channel = getCookieBroadcastChannel();
	if (!channel) return () => {};
	const onMessage = (e: MessageEvent) => {
		const config = peekCurrentConfig();
		if (!config || config.mode !== 'cookie') return;
		if (!hasLocale(config, e.data) || e.data === current()) return;
		refetchPage();
	};
	channel.addEventListener('message', onMessage);
	return () => channel.removeEventListener('message', onMessage);
}
