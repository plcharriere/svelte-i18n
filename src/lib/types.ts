export type LocaleCode = string;

export type RoutingMode = 'path' | 'cookie' | 'domain';

export type LocaleDefinition = {
	label?: string;
	nativeLabel?: string;
	rtl?: boolean;
	parent?: LocaleCode;
	domains?: string[];
	load?: LocaleLoader;
};

export type ResolvedLocaleDefinition = {
	code: LocaleCode;
	label?: string;
	nativeLabel?: string;
	rtl: boolean;
	parent?: LocaleCode;
	domains: string[];
};

export type LocaleInfo = {
	code: LocaleCode;
	label?: string;
	nativeLabel?: string;
	rtl: boolean;
};

export type LocaleLoader = () => Promise<unknown>;

export type LocaleLoaderMap = Record<string, LocaleLoader>;

export type Dictionary = { [key: string]: Dictionary | string };

export type LocalesMap = Record<LocaleCode, LocaleDefinition>;

export type I18nConfig<L extends LocalesMap = LocalesMap> = {
	/**
	 * How the active locale is resolved per request. Defaults to `'path'`.
	 */
	mode?: RoutingMode;
	defaultLocale?: LocaleCode;
	/**
	 * What to do when a request hits the default locale's prefixed path
	 * (e.g. `/en/about` when the default locale is `en`). Path mode only —
	 * ignored in cookie/domain modes.
	 *
	 * - `'redirect'` (default) — 301 from `/en/about` to `/about` (the
	 *   unprefixed canonical). One canonical URL per page.
	 * - `'allow'` — both `/about` and `/en/about` render. Two URLs serve
	 *   the same content.
	 * - `'404'` — `/en/about` returns Not Found. Strictest canonical.
	 */
	defaultLocalePath?: 'redirect' | 'allow' | '404';
	locales: L;
	strict?: boolean;
	cookieName?: string;
	domainFallback?: 'default' | '404';
	/**
	 * Emit `<link rel="canonical">` + hreflang alternates from `<I18n />`.
	 * Defaults to `true`. Pass `false` to suppress the library's SEO output
	 * (e.g. when another tool manages canonical / hreflang tags).
	 */
	seo?: boolean;
	/**
	 * Cross-tab locale sync via `BroadcastChannel`. Cookie mode only —
	 * ignored in path/domain modes. Defaults to `true`.
	 */
	syncTabs?: boolean;
	/**
	 * Emit dev diagnostics (missing keys, fallback-to-default, missing
	 * params) via `console.warn`. Defaults to `true`. Set `false` for
	 * configs where fallback is expected behavior (e.g. multi-tenant CMS
	 * content). `strict: true` still throws regardless.
	 */
	warnings?: boolean;
	/**
	 * `BroadcastChannel` name used when `syncTabs` is enabled. Defaults to
	 * `'svelte-i18n'`. Override if you have multiple apps on the same origin
	 * that should not share the channel.
	 */
	syncChannel?: string;
};

export type ResolvedI18nConfig = {
	mode: RoutingMode;
	defaultLocale: LocaleCode;
	defaultLocalePath: 'redirect' | 'allow' | '404';
	locales: Record<LocaleCode, ResolvedLocaleDefinition>;
	codes: LocaleCode[];
	loaders: LocaleLoaderMap;
	strict: boolean;
	cookieName: string;
	domainFallback: 'default' | '404';
	seo: boolean;
	syncTabs: boolean;
	syncChannel: string;
	warnings: boolean;
};

export type SeoLinks = {
	canonical: string;
	alternates: { hreflang: string; href: string }[];
	xDefault?: string;
};

/** The serializable half of a `ResolvedI18nConfig` (everything but the loaders). Multi-tenant pages
 *  ship it to the client so client-side APIs (`t()`, `setLocale()`, `getLocales()`…) resolve against
 *  the tenant's config instead of the process singleton — the AsyncLocalStorage scope only exists on
 *  the server, so without this the client would fall back to the app's own `createI18n()` config. */
export type ClientI18nConfig = Omit<ResolvedI18nConfig, 'loaders'>;

export type I18nPageData = {
	locale: LocaleCode;
	rtl?: boolean;
	dictionaries?: Record<LocaleCode, Dictionary>;
	seo?: SeoLinks;
	clientConfig?: ClientI18nConfig;
};

declare const __typedParams: unique symbol;
export type TypedMessageBrand<T> = string & {
	readonly [__typedParams]: T;
};

type UnionToIntersection<U> = (
	U extends unknown ? (x: U) => void : never
) extends (x: infer I) => void
	? I
	: never;

type SchemaLeaves<L extends LocalesMap> = {
	[K in keyof L]: L[K] extends { load: () => Promise<infer M> }
		? M extends { default: infer D }
			? D
			: never
		: never;
}[keyof L];

export type SchemaFromLocales<L extends LocalesMap> = [
	SchemaLeaves<L>
] extends [never]
	? undefined
	: UnionToIntersection<SchemaLeaves<L>>;

type Join<P extends string, K extends string | number> = P extends '' ? `${K}` : `${P}.${K}`;

// Numeric keys (`{ errors: { 404: 'Not found' } }`) are keys too: `keyof` reports them as numbers.
// A dictionary typed with an index signature (e.g. annotated as `Dictionary`) has no known leaves,
// so any key under it is accepted instead of recursing forever (TS2589).
export type Leaves<T, P extends string = ''> = T extends string
	? P
	: T extends readonly unknown[]
		? never
		: T extends Record<string, unknown>
			? string extends keyof T
				? Join<P, string>
				: {
						[K in keyof T & (string | number)]: Leaves<T[K], Join<P, K>>;
					}[keyof T & (string | number)]
			: never;

type KeyIn<T, K extends string> = K extends keyof T
	? K
	: K extends `${infer N extends number}`
		? N extends keyof T
			? N
			: never
		: never;

export type ValueAt<T, K extends string> = K extends `${infer Head}.${infer Rest}`
	? KeyIn<T, Head> extends never
		? never
		: ValueAt<T[KeyIn<T, Head>], Rest>
	: KeyIn<T, K> extends never
		? never
		: T[KeyIn<T, K>];

export type TypedKey<S> = [S] extends [undefined]
	? string
	: Leaves<S> & string;

export type TypedArgs<S, K extends string> = [S] extends [undefined]
	? [params?: Record<string, unknown>]
	: ValueAt<S, K> extends TypedMessageBrand<infer P>
		? [params: P]
		: [params?: Record<string, unknown>];
