import { normalizeConfig, setCurrentConfig } from './config.ts';
import {
	isLoadingLocale as rawIsLoadingLocale,
	getLoadingLocale as rawGetLoadingLocale
} from './loading.svelte.ts';
import {
	setLocale as rawSetLocale,
	getCurrentLocale as rawGetCurrentLocale,
	getDefaultLocale as rawGetDefaultLocale,
	getLocales as rawGetLocales,
	localizeHref as rawLocalizeHref
} from './locale.ts';
import { goto as rawGoto } from './navigation.ts';
import RawT from './RichText.svelte';
import { t as rawT } from './t.svelte.ts';
import { translator as rawTranslator } from './translator.ts';
import type {
	I18nConfig,
	I18nPageData,
	LocaleInfo,
	LocalesMap,
	SchemaFromLocales,
	TypedArgs,
	TypedKey,
	TypedTComponent
} from './types.ts';

export type LocaleCodeOf<L extends LocalesMap> = keyof L & string;

export type TypedLocaleInfo<L extends LocalesMap> = LocaleInfo & {
	code: LocaleCodeOf<L>;
};

export type TypedT<S = undefined> = <K extends TypedKey<S>>(
	key: K,
	...args: TypedArgs<S, K>
) => string;

export type I18nInstance<L extends LocalesMap> = {
	t: TypedT<SchemaFromLocales<L>>;
	/** `t()` as a component, for messages with links, bold or components in them: `<T key="…">`. */
	T: TypedTComponent<SchemaFromLocales<L>>;
	/** A typed `t()` for universal loads, bound to the page's i18n data (see `translator`). */
	translator: (data: { i18n?: I18nPageData }) => TypedT<SchemaFromLocales<L>>;
	setLocale: (code: LocaleCodeOf<L>) => Promise<void>;
	getCurrentLocale: () => TypedLocaleInfo<L>;
	getDefaultLocale: () => TypedLocaleInfo<L>;
	getLocales: () => TypedLocaleInfo<L>[];
	localizeHref: (href: string, locale?: LocaleCodeOf<L>) => string;
	/** SvelteKit's `goto()`, staying in the active locale. */
	goto: typeof rawGoto;
	isLoadingLocale: (code?: LocaleCodeOf<L>) => boolean;
	getLoadingLocale: () => LocaleCodeOf<L> | undefined;
};

export function createI18n<L extends LocalesMap>(
	config: I18nConfig<L>
): I18nInstance<L> {
	const resolved = normalizeConfig(config);
	setCurrentConfig(resolved);
	return {
		t: rawT,
		T: RawT,
		translator: rawTranslator,
		setLocale: rawSetLocale,
		getCurrentLocale: rawGetCurrentLocale,
		getDefaultLocale: rawGetDefaultLocale,
		getLocales: rawGetLocales,
		localizeHref: rawLocalizeHref,
		goto: rawGoto,
		isLoadingLocale: rawIsLoadingLocale,
		getLoadingLocale: rawGetLoadingLocale
	} as unknown as I18nInstance<L>;
}
