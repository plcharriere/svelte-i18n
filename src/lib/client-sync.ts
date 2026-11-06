import { goto, invalidateAll } from '$app/navigation';
import { getCookieBroadcastChannel } from './broadcast.ts';
import { hasLocale, peekCurrentConfig } from './config.ts';
import type { LocaleCode } from './types.ts';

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
	return () => channel.removeEventListener('message', onMessage);
}
