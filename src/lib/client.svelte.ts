import { beforeNavigate, goto } from '$app/navigation';
import { page } from '$app/state';
import { DEV } from 'esm-env';
import { setClientLocaleAccessor, setClientPageAccessor } from './active-locale.ts';
import { listenForDevReloads } from './client-dev.ts';
import { localizedNavigationTarget, observeLinks, rewriteLinks } from './client-links.ts';
import { listenForTabSwitches, saveFollowedLocale } from './client-sync.ts';
import { peekCurrentConfig } from './config.ts';
import { isInterceptionSuspended } from './intercept.ts';
import { languageTag } from './intl-locale.ts';
import { announceHeldTexts, textsOf } from './shared-texts.ts';
import type { I18nPageData } from './types.ts';
import { notice } from './warnings.ts';

// The rendered page's i18n data. In the browser it is the one source of the active locale and of
// the dictionaries t() reads: a page renders against its own data in the same update that brings
// it (with Svelte's async rendering, the new page renders before <I18n />'s effects run), and there
// is no second copy to keep in step. Reading `page.data` is reactive, so t() follows every
// navigation.
const pageI18n = () => (page.data as { i18n?: I18nPageData } | undefined)?.i18n;

if (typeof window !== 'undefined') {
	setClientPageAccessor(pageI18n);
	setClientLocaleAccessor(() => pageI18n()?.locale);
	listenForDevReloads();
	// In development, SvelteKit makes these requests its own way: they bring everything.
	if (!DEV) announceHeldTexts();
}

/** Called by <I18n />: keep the document and its links in step with the page. */
export function setupI18n(read: () => I18nPageData): void {
	if (typeof window === 'undefined') return;

	const data = $derived(read());
	const locale = $derived(data.locale);
	const rtl = $derived(data.rtl ?? false);

	// Texts left out for a browser that had them, in an answer that a cache then gave this one.
	$effect(() => {
		if (textsOf(data).includes(undefined)) window.location.reload();
	});

	$effect(() => {
		document.documentElement.lang = languageTag(locale);
		document.documentElement.dir = rtl ? 'rtl' : 'ltr';
	});

	// Path mode: a full pass when the locale changes (re-localizing the links we localized
	// before), then localize links as they're rendered.
	$effect(() => {
		const config = peekCurrentConfig();
		if (config?.mode === 'path') rewriteLinks(document, locale, config);
	});
	// On the default locale's pages links stay as written, so nothing needs watching until a visit to
	// another locale. From then on, a link can come back localized for it: a menu taken out of the
	// document during a switch, for one.
	let localized = false;
	const watching = $derived((localized ||= locale !== peekCurrentConfig()?.defaultLocale));
	$effect(() => {
		const config = peekCurrentConfig();
		if (config?.mode === 'path' && watching) return observeLinks(document.body, () => locale, config);
	});

	beforeNavigate((nav) => {
		if (isInterceptionSuspended()) return;
		const config = peekCurrentConfig();
		if (!config) return;
		const target = localizedNavigationTarget(nav, locale, config);
		if (!target) return;
		if (DEV) {
			notice(
				'unlocalized-goto',
				`goto('${nav.to!.url.pathname}') was issued again as '${target}': its options are lost and ` +
					`its promise has already settled. Use the \`goto\` that createI18n() returns.`
			);
		}
		nav.cancel();
		goto(target);
	});

	$effect(() => saveFollowedLocale(() => locale));
	$effect(() => listenForTabSwitches(() => locale));
}
