import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

export type RequestI18nState = {
	locale: LocaleCode;
	config?: ResolvedI18nConfig;
};

type Storage = {
	run<T>(state: RequestI18nState, fn: () => T): T;
	getStore(): RequestI18nState | undefined;
};

let storage: Storage = {
	run: (_state, fn) => fn(),
	getStore: () => undefined
};

export function setStorage(s: Storage): void {
	storage = s;
}

export function runWithI18n<T>(state: RequestI18nState, fn: () => T): T {
	return storage.run(state, fn);
}

export function getServerLocale(): LocaleCode | undefined {
	return storage.getStore()?.locale;
}

export function getServerConfig(): ResolvedI18nConfig | undefined {
	return storage.getStore()?.config;
}
