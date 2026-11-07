import { describe, expect, it } from 'vitest';
import type { Dictionary } from '../../src/lib/types.ts';
import { pruneDicts } from '../../src/lib/prune.ts';

// One locale: the dictionary cut down to `keys`.
const pickKeys = (dict: Dictionary, keys: string[]) => pruneDicts(['x'], { x: dict }, keys).x;

describe('pruneDicts — one locale', () => {
	const dict = {
		home: {
			title: 'Home',
			features: {
				cart: { title: 'Cart', body: 'items' },
				seo: { title: 'SEO', body: 'links' }
			}
		},
		cart: {
			title: 'My cart',
			empty: 'Empty'
		},
		nav: { home: 'Home', cart: 'Cart' }
	};

	it('copies only listed leaf keys', () => {
		const out = pickKeys(dict, ['home.title', 'nav.home']);
		expect(out).toEqual({
			home: { title: 'Home' },
			nav: { home: 'Home' }
		});
	});

	it('creates nested objects as needed', () => {
		const out = pickKeys(dict, ['home.features.cart.title']);
		expect(out).toEqual({
			home: { features: { cart: { title: 'Cart' } } }
		});
	});

	it('silently skips missing keys', () => {
		const out = pickKeys(dict, ['nonexistent.key', 'home.title']);
		expect(out).toEqual({ home: { title: 'Home' } });
	});

	it('stops traversal when path hits a non-object', () => {
		const out = pickKeys(dict, ['home.title.extra', 'cart.title']);
		expect(out).toEqual({ cart: { title: 'My cart' } });
	});

	it('handles top-level keys', () => {
		const out = pickKeys(dict, ['cart']);
		expect(out).toEqual({
			cart: { title: 'My cart', empty: 'Empty' }
		});
	});

	it('returns empty dict when no keys match', () => {
		expect(pickKeys(dict, ['unknown.a', 'unknown.b'])).toEqual({});
	});

	it('returns empty dict for empty key list', () => {
		expect(pickKeys(dict, [])).toEqual({});
	});

	it('does not mutate input', () => {
		const snapshot = JSON.stringify(dict);
		pickKeys(dict, ['home.title', 'cart.title']);
		expect(JSON.stringify(dict)).toBe(snapshot);
	});
});

describe('pruneDicts (fallback-aware)', () => {
	it('child claims every key it has; ancestor ships only the gaps', () => {
		const dicts = {
			fr: { cart: { title: 'Panier', empty: 'Vide' }, nav: { home: 'Accueil' } },
			en: {
				cart: { title: 'Cart', empty: 'Empty', more: 'More' },
				nav: { home: 'Home' }
			}
		};
		const out = pruneDicts(['fr', 'en'], dicts, [
			'cart.title',
			'cart.empty',
			'cart.more',
			'nav.home'
		]);
		expect(out.fr).toEqual({
			cart: { title: 'Panier', empty: 'Vide' },
			nav: { home: 'Accueil' }
		});
		// Only the key missing from fr:
		expect(out.en).toEqual({ cart: { more: 'More' } });
	});

	it('ships empty `{}` for a fallback when the child is complete', () => {
		const dicts = {
			fr: { cart: { title: 'Panier' } },
			en: { cart: { title: 'Cart' } }
		};
		const out = pruneDicts(['fr', 'en'], dicts, ['cart.title']);
		expect(out.fr).toEqual({ cart: { title: 'Panier' } });
		expect(out.en).toEqual({});
	});

	it('handles multi-hop chains (child → parent → default)', () => {
		const dicts = {
			'en-GB': { common: { colour: 'Colour' } },
			en: {
				common: { colour: 'Color', footer: 'Footer' },
				nav: { home: 'Home' }
			}
		};
		const out = pruneDicts(
			['en-GB', 'en'],
			dicts,
			['common.colour', 'common.footer', 'nav.home']
		);
		expect(out['en-GB']).toEqual({ common: { colour: 'Colour' } });
		// Everything en-GB didn't have:
		expect(out.en).toEqual({
			common: { footer: 'Footer' },
			nav: { home: 'Home' }
		});
	});

	it('silently skips locales absent from the dicts map', () => {
		const dicts = { en: { cart: { title: 'Cart' } } };
		const out = pruneDicts(['fr', 'en'], dicts, ['cart.title']);
		expect(out.fr).toBeUndefined();
		expect(out.en).toEqual({ cart: { title: 'Cart' } });
	});
});

describe('pruneDicts manifest patterns', () => {
	const dicts = {
		'en-GB': { errors: { http_404: 'Not found (GB)' }, nav: { home: 'Home' } },
		en: {
			errors: { http_404: 'Not found', http_500: 'Oops', other: 'Other' },
			nav: { home: 'Home', cart: 'Cart' }
		}
	};

	it('expands a prefix to every key under it, across the chain', () => {
		const out = pruneDicts(['en-GB', 'en'], dicts, ['errors.http_*', 'nav.home']);
		expect(out['en-GB']).toEqual({ errors: { http_404: 'Not found (GB)' }, nav: { home: 'Home' } });
		// en fills only what en-GB lacks under the prefix.
		expect(out.en).toEqual({ errors: { http_500: 'Oops' } });
	});

	it('ships everything for `*` (a route with a dynamic key)', () => {
		expect(pruneDicts(['en-GB', 'en'], dicts, ['*'])).toBe(dicts);
	});

	it('never reads inherited properties', () => {
		const dict = { a: { b: 'x' } };
		expect(pickKeys(dict, ['constructor', 'a.toString', '__proto__.polluted', 'a.b'])).toEqual({
			a: { b: 'x' }
		});
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});
});

describe('pruneDicts — subtree keys', () => {
	it('fills the leaves a locale lacks from its fallback', () => {
		const dicts = {
			fr: { cart: { title: 'Panier' } },
			en: { cart: { title: 'Cart', empty: 'Your cart is empty' }, other: 'x' }
		};
		expect(pruneDicts(['fr', 'en'], dicts, ['cart'])).toEqual({
			fr: { cart: { title: 'Panier' } },
			en: { cart: { empty: 'Your cart is empty' } }
		});
	});
});
