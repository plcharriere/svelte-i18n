import RichText from './RichText.svelte';
import type { TypedTComponent } from './types.ts';

export {
	createI18n,
	type I18nInstance,
	type LocaleCodeOf,
	type TypedLocaleInfo,
	type TypedT
} from './create.ts';
export { schema, typed } from './schema.ts';
export {
	setLocale,
	getCurrentLocale,
	getDefaultLocale,
	getLocales,
	localizeHref
} from './locale.ts';
export { isLoadingLocale, getLoadingLocale } from './loading.svelte.ts';
export { goto } from './navigation.ts';
export { createI18nReroute, getRequestLocale } from './reroute.ts';
export { getSeoLinks } from './seo.ts';
export { translator, type Translate } from './translator.ts';
export { default as I18n } from './I18n.svelte';
/** `<T>` with any key and params: the one `createI18n()` returns checks them. */
export const T = RichText as unknown as TypedTComponent;
export {
	primeDictionary,
	getCachedDictionary,
	loadDictionary,
	loadChain
} from './dictionary.ts';
export type {
	I18nConfig,
	CookieOptions,
	LocaleCode,
	LocaleDefinition,
	ResolvedI18nConfig,
	ResolvedLocaleDefinition,
	LocaleInfo,
	LocaleLoader,
	LocaleLoaderMap,
	Dictionary,
	RoutingMode,
	SeoLinks,
	SeoOptions,
	I18nPageData,
	TypedKey,
	TypedArgs,
	TypedMessageBrand,
	TagSnippet,
	TProps,
	TypedTComponent,
	SchemaFromLocales,
	LocalesMap,
	Leaves,
	ValueAt
} from './types.ts';
