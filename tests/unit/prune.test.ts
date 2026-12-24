import { describe, expect, it } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { resolveMessageIn } from '../../src/lib/dictionary.ts';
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

	it('ships every key once for `*` (a route with a dynamic key)', () => {
		// `en` leaves out what `en-GB` already has: it could never be read.
		const gb = { errors: { http_404: 'Not found (GB)' }, nav: { home: 'Home' } };
		const all = pruneDicts(['en-GB', 'en'], { 'en-GB': gb, en: { errors: { http_404: 'Not found', http_500: 'Oops' }, nav: { home: 'Home' } } }, ['*']);
		expect(all).toEqual({ 'en-GB': gb, en: { errors: { http_500: 'Oops' } } });
	});

	it('never reads inherited properties', () => {
		const dict = { a: { b: 'x' } };
		expect(pickKeys(dict, ['constructor', 'a.toString', '__proto__.polluted', 'a.b'])).toEqual({
			a: { b: 'x' }
		});
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});
});

describe('pruneDicts — what t() finds', () => {
	it('is the same in the pruned dictionaries as in the full ones', () => {
		// Random dictionaries where a key can be a text in one locale and a subtree in another.
		let seed = 7;
		const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
		const NAMES = ['a', 'b', 'c'];
		const make = (depth: number, tag: string): Dictionary => {
			const d: Dictionary = {};
			for (const n of NAMES) {
				const r = rand();
				if (r < 0.3) continue;
				d[n] = r < 0.65 || depth === 2 ? `${tag}:${n}${depth}` : make(depth + 1, tag);
			}
			return d;
		};
		const every: string[] = [];
		for (const x of NAMES) for (const y of ['', ...NAMES]) for (const z of y ? ['', ...NAMES] : ['']) every.push([x, y, z].filter(Boolean).join('.'));
		const config = normalizeConfig({
			defaultLocale: 'en',
			warnings: false,
			locales: { en: {}, pt: {}, 'pt-BR': { parent: 'pt' } }
		});
		setCurrentConfig(config);
		const chain = ['pt-BR', 'pt', 'en'];
		let found = 0;
		for (let i = 0; i < 1500; i++) {
			const full = { 'pt-BR': make(0, 'br'), pt: make(0, 'pt'), en: make(0, 'en') };
			const some = every.filter(() => rand() < 0.2);
			for (const keys of [['*'], some, some.map((k) => k + '.*')]) {
				const page = (dictionaries: Record<string, Dictionary>) => ({ locale: 'pt-BR', dictionaries });
				const [whole, shipped] = [page(full), page(pruneDicts(chain, full, keys))];
				const read = keys[0] === '*' ? every : keys.some((k) => k.endsWith('*')) ? every.filter((k) => keys.some((p) => k.startsWith(p.slice(0, -1)))) : keys;
				for (const key of read) {
					const want = resolveMessageIn(whole, key, config)?.message;
					if (want !== undefined) found++;
					expect([key, resolveMessageIn(shipped, key, config)?.message]).toEqual([key, want]);
				}
			}
		}
		expect(found).toBeGreaterThan(10000);
	});
});

describe('pruneDicts — subtree keys', () => {
	it('ships a text whose key is a subtree in another locale', () => {
		expect(pruneDicts(['fr', 'en'], { fr: { menu: 'Menu' }, en: { menu: { home: 'Home' } } }, ['menu'])).toEqual({
			fr: { menu: 'Menu' },
			en: { menu: { home: 'Home' } }
		});
	});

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
