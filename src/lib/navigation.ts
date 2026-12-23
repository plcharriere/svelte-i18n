import { goto as kitGoto } from '$app/navigation';
import { getActiveLocale } from './active-locale.ts';
import { localizedNavigationTarget } from './client-links.ts';
import { getCurrentConfig } from './config.ts';

/**
 * SvelteKit's `goto()`, staying in the active locale: in path mode, `goto('/cart')` on `/fr/…` goes
 * to `/fr/cart`. URLs that already name a locale, relative ones that stay in it and other origins go
 * through as they are, and so does everything in the other modes.
 *
 * An unprefixed URL passed to SvelteKit's own `goto` is caught by `<I18n />`, but late: the call is
 * cancelled and issued again, so its options are lost and its promise settles at once. During
 * another navigation SvelteKit doesn't even announce it, and it lands in the default locale.
 */
export function goto(
	url: Parameters<typeof kitGoto>[0],
	options?: Parameters<typeof kitGoto>[1]
): ReturnType<typeof kitGoto> {
	if (typeof window === 'undefined') return kitGoto(url, options); // SvelteKit's own error
	const config = getCurrentConfig();
	const to = { url: typeof url === 'string' ? new URL(url, document.baseURI) : url };
	const active = getActiveLocale() ?? config.defaultLocale;
	return kitGoto(localizedNavigationTarget({ type: 'goto', to }, active, config) ?? url, options);
}
