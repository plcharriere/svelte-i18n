import { beforeNavigate, goto } from '$app/navigation';
import { page } from '$app/state';
import { setClientLocaleAccessor, setClientPageAccessor } from './active-locale.ts';
import { listenForDevReloads } from './client-dev.ts';
import { localizedNavigationTarget, observeLinks, rewriteLinks } from './client-links.ts';
import { listenForTabSwitches } from './client-sync.ts';
import { peekCurrentConfig } from './config.ts';
import { primeDictionary } from './dictionary.ts';
import { isInterceptionSuspended } from './intercept.ts';
import type { Dictionary, I18nPageData, LocaleCode } from './types.ts';

// The browser's active locale, set by <I18n /> and setLocale(): the page data's.
let code = $state<LocaleCode | undefined>(undefined);

// The rendered page's i18n data. t() reads its locale and dictionaries from here rather than from
// what <I18n /> copies into the dictionary cache, so a page renders against its own data in the
// same update that brings it: with Svelte's async rendering, the new page renders before
// <I18n />'s effects run. Reading `page.data` is reactive, so t() follows every navigation.
const pageI18n = () => (page.data as { i18n?: I18nPageData } | undefined)?.i18n;

if (typeof window !== 'undefined') {
	setClientPageAccessor(pageI18n);
	setClientLocaleAccessor(() => pageI18n()?.locale ?? code);
	listenForDevReloads();
}

export function setActiveCode(value: LocaleCode): void {
	code = value;
}

function primeChain(data: I18nPageData): void {
	if (!data.dictionaries) return;
	for (const [c, dict] of Object.entries(data.dictionaries)) {
		primeDictionary(c, dict as Dictionary);
	}
}

/** Called by <I18n />: adopt each page's locale and dictionaries, and keep the document in step. */
export function setupI18n(read: () => I18nPageData): void {
	if (typeof window === 'undefined') return;

	const initial = read();
	if (code === undefined) code = initial.locale;
	primeChain(initial);

	const data = $derived(read());
	const locale = $derived(data.locale);
	const rtl = $derived(data.rtl ?? false);
	const active = () => code ?? locale;

	// Keep the cache (getCachedDictionary, loadDictionary) and `code` in step with the page.
	$effect.pre(() => {
		primeChain(data);
		if (code !== locale) code = locale;
	});

	$effect(() => {
		document.documentElement.lang = locale;
		document.documentElement.dir = rtl ? 'rtl' : 'ltr';
	});

	// Path mode: a full pass when the locale changes (re-localizing the links we localized
	// before), then localize links as they're rendered.
	$effect(() => {
		const config = peekCurrentConfig();
		if (config?.mode === 'path') rewriteLinks(document, locale, config);
	});
	$effect(() => {
		const config = peekCurrentConfig();
		if (config?.mode === 'path') return observeLinks(document.body, active, config);
	});

	beforeNavigate((nav) => {
		if (isInterceptionSuspended()) return;
		const config = peekCurrentConfig();
		if (!config) return;
		const target = localizedNavigationTarget(nav, active(), config);
		if (!target) return;
		nav.cancel();
		goto(target);
	});

	$effect(() => listenForTabSwitches(() => code));
}
