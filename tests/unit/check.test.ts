import { describe, expect, it } from 'vitest';
import { compareTexts, markDeclared, type LocaleTexts } from '../../src/lib/check.ts';

type Texts = Record<string, unknown>;

/** A text written with `typed<{ …params }>()`, or, with `null`, with a type that isn't spelled out. */
const typed = (text: string, params: string[] | null) => Object.assign(new String(text), { params });

function check(locales: Record<string, Texts | LocaleTexts>, tagged?: string[], defaultLocale = 'en') {
	const list = Object.entries(locales).map(([code, l]) =>
		'texts' in l || 'error' in l ? ({ ...l, code } as LocaleTexts) : { code, texts: l }
	);
	return compareTexts({ defaultLocale, locales: list }, tagged).map(({ text, minor }) => (minor ? `(${text})` : text));
}

describe('compareTexts()', () => {
	it('has nothing to say about complete translations', () => {
		expect(
			check({
				en: { a: 'A', cart: { items: '{count, plural, one {# item} other {# items}}' }, list: ['x', 'y'] },
				fr: { a: "L'A", cart: { items: '{count, plural, one {# article} other {# articles}}' }, list: ['x', 'y'] },
				'fr-CA': { code: 'fr-CA', parent: 'fr', texts: { a: 'Â' } },
				'fr-CH': { code: 'fr-CH', parent: 'fr', texts: {} }
			})
		).toEqual([]);
	});

	it('lists what is missing, whole groups as one, and what only one locale has', () => {
		const seo = { title: 'T', body: 'B' };
		expect(check({ en: { a: 'A', nav: { home: 'H', cart: 'C' }, seo }, fr: { a: 'A', nav: { home: 'H', crat: 'C' } } })).toEqual([
			"fr: 3 of 5 texts missing, shown in en: nav.cart, seo.* (2)",
			"fr: 1 text that en doesn't have: nav.crat"
		]);
		expect(check({ en: { a: 'A', b: 'B' }, fr: {} })).toEqual(['fr: 2 of 2 texts missing, shown in en']);
		const many = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`k${i}`, 'x']));
		expect(check({ en: { ...many, z: 'z' }, fr: { z: 'z' } })[0]).toMatch(/^fr: 14 of 15 .*: k0, .*k9 and 4 more$/);
	});

	it("leaves a variant's missing texts to its parent, but not its typos", () => {
		expect(
			check({ en: { a: 'A' }, 'en-GB': { code: 'en-GB', parent: 'en', texts: { b: 'B' } }, fr: { a: 'A' } })
		).toEqual(["en-GB: 1 text that en doesn't have: b"]);
	});

	it('completes a default locale that is a variant with its parent', () => {
		const locales = { en: { a: 'A', b: 'B' }, 'en-GB': { code: 'en-GB', parent: 'en', texts: { b: 'Bee' } }, fr: { a: 'A' } };
		expect(check(locales, [], 'en-GB')).toEqual(['fr: 1 of 2 texts missing, shown in en-GB: b']);
	});

	it('finds messages that show nothing, or a placeholder as text', () => {
		const problems = check({ en: { a: '{n, plural, one {x}}', b: '{n} b' }, fr: { a: '{n', b: "d'{n}" } });
		expect(problems).toHaveLength(3);
		expect(problems[0]).toMatch(/^en: a can't be read \(MISSING_OTHER_CLAUSE\)/);
		expect(problems[1]).toMatch(/^fr: a can't be read \(.+\), so it shows nothing: \{n$/);
		expect(problems[2]).toMatch(/^fr: b shows a \{placeholder\} as text: .*: d'\{n\}$/);
	});

	it('compares params, wherever they sit', () => {
		expect(
			check({
				en: { a: '{n}', b: 'Hi {name}', c: '{n, plural, one {1} other {{name}}}', d: 'x' },
				fr: { a: '{m}', b: 'Salut', c: '{name}{n, select, other {{x}}}', d: 'x' }
			})
		).toEqual([
			"fr: a uses {m}, which en doesn't, and not {n}",
			'(fr: b leaves out {name})',
			"fr: c uses {x}, which en doesn't"
		]);
	});

	it('accepts a param that a locale declares, since pages must then pass it', () => {
		const en = { a: typed('{n} replies', ['n']) };
		expect(check({ en, fr: { a: typed('{gender} {n}', ['n', 'gender']) } })).toEqual([]);
		expect(check({ en, fr: { a: typed('{gendre} {n}', ['n', 'gender']) } })).toEqual(["fr: a uses {gendre}, which en doesn't"]);
		// `typed<CartParams>(…)`: what it declares can't be told.
		expect(check({ en, fr: { a: typed('{gender} {n}', null) } })).toEqual([]);
		expect(check({ en: { a: typed('{nn}', ['n']) } })).toEqual(["en: a uses {nn}, which its typed<…>() doesn't declare"]);
	});

	it('compares tags, only where <T> shows them', () => {
		const locales = {
			en: { a: '<terms>x</terms> <b>y</b>', e: { x: '<go>x</go>' }, t: '1 < 2 <b>' },
			fr: { a: '<termes>x</termes>', e: { x: 'x<br>' }, t: '1 < 2 <i>' }
		};
		expect(check(locales, ['a', 'e.*'])).toEqual([
			"fr: a uses <termes>, which en doesn't, and not <terms>",
			'(fr: e.x leaves out <go>)'
		]);
		expect(check(locales, [])).toEqual([]);
		expect(check(locales, ['t']).join()).toMatch(/en: t can't be read \(UNCLOSED_TAG\), so <T> shows it as plain text: 1 < 2 <b>.*fr: t can't be read/s);
	});

	it('checks the other locales when one cannot be loaded', () => {
		const broken = { code: 'de', error: new Error('no YAML here') };
		expect(check({ en: { a: 'A' }, fr: {}, de: broken })).toEqual([
			"de: not checked, its texts can't be loaded here: no YAML here",
			'fr: 1 of 1 text missing, shown in en'
		]);
		expect(check({ en: { code: 'en', error: 'x' } as LocaleTexts, fr: { a: '{n' } })).toHaveLength(2);
	});

	it('keeps the report short', () => {
		const texts = (text: string) => Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, text]));
		const problems = check({ en: texts('{n}'), fr: texts('{m}'), es: texts('x') });
		expect(problems).toHaveLength(42);
		expect(problems[20]).toBe('fr: 30 more messages to look at');
		expect(problems[41]).toBe('(es: 30 more messages to look at)');
	});
});

describe('markDeclared()', () => {
	it('keeps the names an inline type declares', () => {
		const cases: [src: string, out: string][] = [
			["typed<{ count: number }>('x')", `typed.declares("count")('x')`],
			['typed<{\n\ta: number;\n\tb?: string\n\treadonly c: Date,\n}>(\n"x")', 'typed.declares("a", "b", "c")(\n"x")'],
			["typed<{ g: 'a:b' | 'c;d:'; o: { in: string; er: 1 }; f: (x: number) => void }>('x')", `typed.declares("g", "o", "f")('x')`],
			["typed<{ 'my-name': string }>('x')", `typed.declares("my-name")('x')`],
			['typed<{}>("x")', 'typed.declares()("x")'],
			// What they declare can't be told: left as they are.
			["typed<Params>('x')", "typed<Params>('x')"],
			["typed<{ a: 1 } & B>('x')", "typed<{ a: 1 } & B>('x')"],
			["typed('x')", "typed('x')"],
			["a = 'typed<{ a: 1 }>(x)' // typed<{ a: 1 }>(x)", "a = 'typed<{ a: 1 }>(x)' // typed<{ a: 1 }>(x)"]
		];
		for (const [src, out] of cases) expect(markDeclared(src), src).toBe(out);
		const file = cases.map(([src]) => `x = ${src};`).join('\n');
		expect(markDeclared(file)).toBe(cases.map(([, out]) => `x = ${out};`).join('\n'));
	});
});
