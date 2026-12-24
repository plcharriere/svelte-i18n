import type { ComponentConstructorOptions, Snippet, SvelteComponent } from 'svelte';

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

export type CookieOptions = {
	/** Defaults to `'/'`: the whole origin. Under `paths.base`, `'/app'` keeps it to the app. */
	path?: string;
	/** `'example.com'` shares the cookie with its subdomains. Defaults to the page's own host. */
	domain?: string;
	/** Defaults to `'lax'`. `'none'` is for sites shown in another site's frame. */
	sameSite?: 'lax' | 'strict' | 'none';
	/** In seconds. Defaults to a year. */
	maxAge?: number;
};

export type I18nConfig<L extends LocalesMap = LocalesMap> = {
	/**
	 * How the active locale is resolved per request. Defaults to `'path'`.
	 */
	mode?: RoutingMode;
	/** One of the codes in `locales`. Defaults to `'en'`. */
	defaultLocale?: keyof L & string;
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
	/** Cookie mode: the locale cookie's name. Defaults to `'locale'`. */
	cookieName?: string;
	/** Cookie mode: the locale cookie's attributes. It's `Secure` over https whatever they are. */
	cookieOptions?: CookieOptions;
	domainFallback?: 'default' | '404';
	/**
	 * Emit `<link rel="canonical">` + hreflang alternates from `<I18n />`.
	 * Defaults to `true`. Pass `false` to suppress the library's SEO output
	 * (e.g. when another tool manages canonical / hreflang tags), or options.
	 */
	seo?: boolean | SeoOptions;
	/**
	 * IANA time zone (`'Europe/Paris'`) for the dates and times in messages. By default each
	 * machine uses its own: a page rendered on a server in UTC can show another day than the
	 * visitor's browser, which then changes the text on hydration.
	 */
	timeZone?: string;
	/**
	 * Cookie mode only: until the visitor has a locale cookie, use the language their browser asks for
	 * (`Accept-Language`) instead of the default locale. The guess sets no cookie. Ignored in
	 * path/domain modes, where the URL decides. Defaults to `false`.
	 */
	detectLocale?: boolean;
	/**
	 * Cross-tab locale sync via `BroadcastChannel`. Cookie mode only —
	 * ignored in path/domain modes. Defaults to `true`.
	 */
	syncTabs?: boolean;
	/**
	 * Emit diagnostics (missing keys, fallback-to-default, missing params…)
	 * via `console.warn`. Defaults to `true`. Set `false` where fallback is
	 * expected, e.g. content translated only in part on purpose. Each kind
	 * is reported once per key, capped at 1,000 keys per process.
	 * `strict: true` still throws regardless.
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
	cookieOptions: CookieOptions & Required<Omit<CookieOptions, 'domain'>>;
	domainFallback: 'default' | '404';
	seo: boolean;
	seoOrigin?: string;
	seoKeepParams: string[];
	timeZone?: string;
	detectLocale: boolean;
	syncTabs: boolean;
	syncChannel: string;
	warnings: boolean;
	/** SvelteKit's `paths.base` (`''` or `/app`): path-mode URLs put the locale after it. */
	base: string;
};

export type SeoOptions = {
	/**
	 * The site's public origin (`'https://example.com'`), for canonical and hreflang URLs. By default
	 * they take the request's, which is wrong behind a proxy that doesn't pass the public host, and on
	 * preview deployments. To prerender, set SvelteKit's `paths.origin` instead: its crawler finds the
	 * translated pages through hreflang links to that origin only.
	 * In domain mode only its protocol is used: hosts come from `domains`.
	 */
	origin?: string;
	/** Query parameters that make a different page (`['page']`) and stay in the URLs. The others are
	 *  dropped, as `?utm_source=…` should be. Defaults to none. */
	keepParams?: string[];
};

export type SeoLinks = {
	canonical: string;
	alternates: { hreflang: string; href: string }[];
	xDefault?: string;
};

export type I18nPageData = {
	locale: LocaleCode;
	rtl?: boolean;
	/** The texts of the page, without those in `shared`. */
	dictionaries?: Record<LocaleCode, Dictionary>;
	/** The texts of the layouts it sits in. The browser keeps them, so in the data of the next pages a
	 *  part it already has comes without its texts. */
	shared?: { id: string; dictionaries?: Record<LocaleCode, Dictionary> }[];
	seo?: SeoLinks;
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

// Texts widened to `string`, typed messages kept: locales declared `as const` have different
// literal texts, which would intersect to `never`.
type WidenTexts<T> =
	T extends TypedMessageBrand<unknown> ? T : T extends string ? string : { [K in keyof T]: WidenTexts<T[K]> };

export type SchemaFromLocales<L extends LocalesMap> = [
	SchemaLeaves<L>
] extends [never]
	? undefined
	: UnionToIntersection<WidenTexts<SchemaLeaves<L>>>;

type Join<P extends string, K extends string | number> = P extends '' ? `${K}` : `${P}.${K}`;

// Numeric keys (`{ errors: { 404: 'Not found' } }`) are keys too: `keyof` reports them as numbers.
// A dictionary typed with an index signature (e.g. annotated as `Dictionary`) has no known leaves,
// so any key under it is accepted instead of recursing forever (TS2589).
export type Leaves<T, P extends string = ''> = T extends string
	? P
	: T extends readonly unknown[]
		? never
		: T extends object // not `Record<string, unknown>`: an `interface` has no index signature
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

// The params of each typed message in `V` (a union when the key is): plain strings contribute none.
type ParamsOf<V> = V extends TypedMessageBrand<infer P> ? P : never;

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

/**
 * Whether `K` is every key of the schema at once: a `key: TypedKey<S>` variable, and also what
 * TypeScript falls back to while the key in `t('…')` is unfinished or misspelt. No params can suit
 * every message, and working them out compares all typed messages with each other: seconds per
 * keystroke in the editor with a few hundred of them.
 */
type IsEveryKey<S, K> = [TypedKey<S>] extends [K] ? IsUnion<K> : false;

/**
 * The params argument for key `K`. A union of keys (`t(ok ? 'a' : 'b')`) needs params that suit
 * every message it may name: required if any of them is typed, with all of their params. For any
 * key at all (`t(key)`), they are optional and unchecked.
 */
export type TypedArgs<S, K extends string> = [S] extends [undefined]
	? [params?: Record<string, unknown>]
	: IsEveryKey<S, K> extends true
		? [params?: Record<string, unknown>]
		: [ParamsOf<ValueAt<S, K>>] extends [never]
			? [params?: Record<string, unknown>]
			: [params: UnionToIntersection<ParamsOf<ValueAt<S, K>>>];

/** What a page gives `<T>` for a `<tag>` of the message: `{#snippet terms(content)}…{/snippet}`. */
export type TagSnippet = Snippet<[content: Snippet]>;

type RequiredParams<S, K extends string> = Exclude<TypedArgs<S, K>[0], undefined>;

/**
 * The props of `<T>`: the key, its params (required when the message is typed), and one snippet per
 * tag. Props can't be typed as "any other name", so the last part also admits what the first two are.
 * `NoInfer`: only `key` decides which message it is.
 */
export type TProps<S, K extends TypedKey<S>> = { key: K } & ([] extends TypedArgs<S, NoInfer<K>>
	? { params?: Record<string, unknown> }
	: { params: RequiredParams<S, NoInfer<K>> }) & {
		[tag: string]: TagSnippet | NoInfer<K> | RequiredParams<S, NoInfer<K>> | undefined;
	};

/** The `<T>` component, typed against a schema. Written as a class: Svelte's `Component` type can't be
 *  generic over its props. */
export type TypedTComponent<S = undefined> = {
	new <K extends TypedKey<S>>(options: ComponentConstructorOptions<TProps<S, K>>): SvelteComponent<TProps<S, K>>;
};
