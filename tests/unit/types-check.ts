// Type-level regression checks (run by svelte-check, not vitest).
import type { Dictionary, TypedArgs, TypedKey, TypedMessageBrand } from '../../src/lib/types.ts';

type S = {
	errors: { 404: 'Not found'; '500': 'Oops' };
	cart: { items: TypedMessageBrand<{ count: number }> };
	nav: { home: string };
};

type Assert<T extends true> = T;
type IsEqual<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

export type NumericKeys = Assert<IsEqual<TypedKey<S>, 'errors.404' | 'errors.500' | 'cart.items' | 'nav.home'>>;
export type ParamsRequired = Assert<IsEqual<TypedArgs<S, 'cart.items'>, [params: { count: number }]>>;
export type ParamsOptional = Assert<IsEqual<TypedArgs<S, 'errors.404'>, [params?: Record<string, unknown>]>>;

// A locale annotated with the loose `Dictionary` type accepts any key instead of TS2589.
type Loose = { app: Dictionary };
export type LooseKeys = Assert<IsEqual<TypedKey<Loose>, `app.${string}`>>;
