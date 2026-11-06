import { beforeNavigate, goto } from '$app/navigation';
import { setClientLocaleAccessor } from './active-locale.ts';
import { listenForDevReloads } from './client-dev.ts';
import { localizedNavigationTarget, observeLinks, rewriteLinks } from './client-links.ts';
import { listenForTabSwitches } from './client-sync.ts';
import { peekCurrentConfig } from './config.ts';
import { primeDictionary } from './dictionary.ts';
import { isInterceptionSuspended } from './intercept.ts';
import type { Dictionary, I18nPageData, LocaleCode } from './types.ts';

// The browser's active locale: the page data's, set by <I18n />. Undefined until it mounts.
let code = $state<LocaleCode | undefined>(undefined);

if (typeof window !== 'undefined') {
	setClientLocaleAccessor(() => code);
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
export function setupI18n(source: I18nPageData | (() => I18nPageData)): void {
	const read = typeof source === 'function' ? source : () => source;
	if (typeof window === 'undefined') return;

	const initial = read();
	if (code === undefined) code = initial.locale;
	primeChain(initial);

	const data = $derived(read());
	const locale = $derived(data.locale);
	const rtl = $derived(data.rtl ?? false);
	const active = () => code ?? locale;

	// Before the DOM updates, so the new page renders against its own dictionaries.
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
