// Type-level regression checks (run by svelte-check, not vitest).
import type {
	Dictionary,
	SchemaFromLocales,
	TypedArgs,
	TypedKey,
	TypedMessageBrand,
	TypedTComponent
} from '../../src/lib/types.ts';
import type { Snippet } from 'svelte';

type S = {
	errors: { 404: 'Not found'; '500': 'Oops' };
	cart: { items: TypedMessageBrand<{ count: number }>; total: TypedMessageBrand<{ sum: string }> };
	nav: { home: string };
};

type Assert<T extends true> = T;
type IsEqual<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

export type NumericKeys = Assert<
	IsEqual<TypedKey<S>, 'errors.404' | 'errors.500' | 'cart.items' | 'cart.total' | 'nav.home'>
>;
export type ParamsRequired = Assert<IsEqual<TypedArgs<S, 'cart.items'>, [params: { count: number }]>>;
export type ParamsOptional = Assert<IsEqual<TypedArgs<S, 'errors.404'>, [params?: Record<string, unknown>]>>;

// A union of keys needs params that suit every message it may name.
export type UnionTypedAndPlain = Assert<
	IsEqual<TypedArgs<S, 'cart.items' | 'nav.home'>, [params: { count: number }]>
>;
export type UnionOfTyped = Assert<
	IsEqual<TypedArgs<S, 'cart.items' | 'cart.total'>, [params: { count: number } & { sum: string }]>
>;
export type UnionOfPlain = Assert<
	IsEqual<TypedArgs<S, 'nav.home' | 'errors.404'>, [params?: Record<string, unknown>]>
>;

// Any key at all, as in `(key: TypedKey<S>) => t(key)`: no params can suit every message.
export type AnyKey = Assert<IsEqual<TypedArgs<S, TypedKey<S>>, [params?: Record<string, unknown>]>>;
// The one key of a one-message schema is still that message, not "any key".
type One = { cart: { items: TypedMessageBrand<{ count: number }> } };
export type OnlyKey = Assert<IsEqual<TypedArgs<One, 'cart.items'>, [params: { count: number }]>>;

// A locale annotated with the loose `Dictionary` type accepts any key instead of TS2589.
type Loose = { app: Dictionary };
export type LooseKeys = Assert<IsEqual<TypedKey<Loose>, `app.${string}`>>;

// Locales declared `as const` have different texts; they must still share their keys.
type Loads<T> = { load: () => Promise<{ default: T }> };
type ConstEn = { readonly nav: { readonly home: 'Home' }; readonly cart: { readonly items: TypedMessageBrand<{ count: number }> } };
type ConstFr = { readonly nav: { readonly home: 'Accueil' }; readonly cart: { readonly items: TypedMessageBrand<{ count: number }> } };
type ConstSchema = SchemaFromLocales<{ en: Loads<ConstEn>; fr: Loads<ConstFr> }>;
export type ConstLocales = Assert<IsEqual<TypedKey<ConstSchema>, 'nav.home' | 'cart.items'>>;
type ConstParams = TypedArgs<ConstSchema, 'cart.items'>[0];
export type ConstLocalesKeepParams = Assert<
	[ConstParams] extends [{ count: number }] ? ([{ count: number }] extends [ConstParams] ? true : false) : false
>;

// A locale typed through an interface (no index signature).
interface EnInterface {
	nav: { home: string };
}
export type InterfaceLocale = Assert<
	IsEqual<TypedKey<SchemaFromLocales<{ en: Loads<EnInterface> }>>, 'nav.home'>
>;

// `<T>`: written as the class Svelte's tools see, `<T key="nav.home" />` is `new T({ target, props })`.
declare const T: TypedTComponent<S>;
declare const target: Element;
declare const terms: Snippet<[content: Snippet]>;
export const tags = [
	new T({ target, props: { key: 'nav.home' } }),
	new T({ target, props: { key: 'nav.home', terms, params: { any: 1 } } }),
	new T({ target, props: { key: 'cart.items', params: { count: 1 }, b: terms } }),
	// The content a snippet is given needs no annotation.
	new T({ target, props: { key: 'nav.home', terms: (content) => terms(content satisfies Snippet) } }),
	// @ts-expect-error a misspelt key
	new T({ target, props: { key: 'nav.hone' } }),
	// @ts-expect-error params are required
	new T({ target, props: { key: 'cart.items' } }),
	// @ts-expect-error a param is missing
	new T({ target, props: { key: 'cart.items', params: {} } }),
	// @ts-expect-error a param of the wrong type
	new T({ target, props: { key: 'cart.items', params: { count: 'x' } } }),
	// @ts-expect-error a tag must be a snippet
	new T({ target, props: { key: 'nav.home', terms: 12 } })
];
declare const Loosely: TypedTComponent;
export const loose = new Loosely({ target, props: { key: 'anything', params: { a: 1 }, terms } });
