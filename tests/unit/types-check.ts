// Type-level regression checks (run by svelte-check, not vitest).
import type { Dictionary, TypedArgs, TypedKey, TypedMessageBrand } from '../../src/lib/types.ts';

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

// A locale annotated with the loose `Dictionary` type accepts any key instead of TS2589.
type Loose = { app: Dictionary };
export type LooseKeys = Assert<IsEqual<TypedKey<Loose>, `app.${string}`>>;
