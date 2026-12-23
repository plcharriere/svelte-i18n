import type { I18nPageData, LocaleCode } from './types.ts';

type Accessor = () => LocaleCode | undefined;
type PageAccessor = () => I18nPageData | undefined;
type PathAccessor = () => string | undefined;

let clientAccessor: Accessor | null = null;
let serverAccessor: Accessor | null = null;
let clientPage: PageAccessor | null = null;
let serverPath: PathAccessor | null = null;

export function setClientLocaleAccessor(fn: Accessor): void {
	clientAccessor = fn;
}

export function setServerLocaleAccessor(fn: Accessor): void {
	serverAccessor = fn;
}

/** Server only: how to read the URL path of the request being handled. */
export function setServerPathAccessor(fn: PathAccessor): void {
	serverPath = fn;
}

/** On the server, the URL path of the request being handled, which SvelteKit's `resolve()` makes
 *  its results relative to; `undefined` in the browser, where they are absolute. */
export function getRequestPath(): string | undefined {
	return serverPath?.();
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

/** In the browser, while the page data carries no locale yet. */
export function isClientLocalePending(): boolean {
	return clientAccessor !== null && clientAccessor() === undefined;
}
