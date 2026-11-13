import type { I18nPageData, LocaleCode } from './types.ts';

type Accessor = () => LocaleCode | undefined;
type PageAccessor = () => I18nPageData | undefined;

let clientAccessor: Accessor | null = null;
let serverAccessor: Accessor | null = null;
let clientPage: PageAccessor | null = null;

export function setClientLocaleAccessor(fn: Accessor): void {
	clientAccessor = fn;
}

export function setServerLocaleAccessor(fn: Accessor): void {
	serverAccessor = fn;
}

/** Browser only: how to read the rendered page's i18n data (`page.data.i18n`), reactively. */
export function setClientPageAccessor(fn: PageAccessor): void {
	clientPage = fn;
}

/** In the browser, the i18n data of the page being rendered; `undefined` on the server. */
export function getClientPageData(): I18nPageData | undefined {
	return clientPage?.();
}

export function getActiveLocale(): LocaleCode | undefined {
	return clientAccessor?.() ?? serverAccessor?.();
}

/** Client-side, before `<I18n />` has adopted the page's locale (and primed its dictionaries). */
export function isClientLocalePending(): boolean {
	return clientAccessor !== null && clientAccessor() === undefined;
}
