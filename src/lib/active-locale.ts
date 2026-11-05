import type { LocaleCode } from './types.ts';

type Accessor = () => LocaleCode | undefined;

let clientAccessor: Accessor | null = null;
let serverAccessor: Accessor | null = null;

export function setClientLocaleAccessor(fn: Accessor): void {
	clientAccessor = fn;
}

export function setServerLocaleAccessor(fn: Accessor): void {
	serverAccessor = fn;
}

export function getActiveLocale(): LocaleCode | undefined {
	return clientAccessor?.() ?? serverAccessor?.();
}

/** Client-side, before `<I18n />` has adopted the page's locale (and primed its dictionaries). */
export function isClientLocalePending(): boolean {
	return clientAccessor !== null && clientAccessor() === undefined;
}
