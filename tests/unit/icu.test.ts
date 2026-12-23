import { beforeEach, describe, expect, it, vi } from 'vitest';
import IntlMessageFormat from 'intl-messageformat';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearIcuCache, formatMessage } from '../../src/lib/icu.ts';

beforeEach(() => {
	clearIcuCache();
	vi.restoreAllMocks();
});

const ctx = (key: string) => ({ key });

describe('formatMessage', () => {
	it('interpolates simple variables', () => {
		expect(formatMessage('en', 'Hello {name}', { name: 'Paul' }, ctx('g'))).toBe(
			'Hello Paul'
		);
	});

	it('plural one/other in English', () => {
		const msg = '{count, plural, one {# item} other {# items}}';
		expect(formatMessage('en', msg, { count: 1 }, ctx('c'))).toBe('1 item');
		expect(formatMessage('en', msg, { count: 2 }, ctx('c'))).toBe('2 items');
		expect(formatMessage('en', msg, { count: 0 }, ctx('c'))).toBe('0 items');
	});

	it('plural zero in French', () => {
		const msg = '{count, plural, zero {# article} one {# article} other {# articles}}';
		expect(formatMessage('fr', msg, { count: 0 }, ctx('c'))).toBe('0 article');
		expect(formatMessage('fr', msg, { count: 2 }, ctx('c'))).toBe('2 articles');
	});

	it('select returns the matching option', () => {
		const msg =
			'{gender, select, male {He} female {She} other {They}} replied';
		expect(formatMessage('en', msg, { gender: 'female' }, ctx('p'))).toBe(
			'She replied'
		);
	});

	it('multiple plurals in one message', () => {
		const msg =
			'You have {items, plural, one {# item} other {# items}} and {discount, plural, one {# discount} other {# discounts}}';
		expect(
			formatMessage('en', msg, { items: 3, discount: 1 }, ctx('s'))
		).toBe('You have 3 items and 1 discount');
	});

	it('missing plural param defaults to 0', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const msg = '{count, plural, one {# item} other {# items}}';
		expect(formatMessage('en', msg, {}, ctx('c'))).toBe('0 items');
	});

	it('missing select param takes the other branch', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const msg = '{g, select, male {He} female {She} other {They}}';
		expect(formatMessage('en', msg, {}, ctx('p'))).toBe('They');
	});

	it('a missing date/time param renders the message empty, never a made-up date', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(formatMessage('en', 'Due {d, date, short} at {d, time, short}!', {}, ctx('due'))).toBe('');
		// Reported as what it is: a missing param, not a formatting error on top.
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain('missing-param');
		expect(
			formatMessage('en', 'Due {d, date, short}!', { d: new Date(2026, 0, 5) }, ctx('due'))
		).toBe('Due 1/5/26!');
	});

	it('treats a null date as missing: Intl would format it as 1970', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(formatMessage('en', 'Published {d, date, medium}', { d: null }, ctx('pub'))).toBe('');
		expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('missing-param')]);
		// Also inside the branch that is shown; null stays an ordinary value elsewhere.
		const msg = '{s, select, a {On {d, date, medium}} other {Hi {name}}}';
		expect(formatMessage('en', msg, { s: 'a', d: null }, ctx('branch'))).toBe('');
		expect(formatMessage('en', msg, { s: 'b', d: null, name: null }, ctx('branch'))).toBe('Hi ');
		expect(warn).toHaveBeenCalledTimes(2);
	});

	it('missing plain variable resolves to empty string', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(formatMessage('en', 'Hello {name}', {}, ctx('g'))).toBe('Hello ');
	});

	it('malformed ICU message returns empty string instead of throwing', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		// Unclosed brace — IntlMessageFormat throws at construction; our catch
		// path must swallow it and return ''.
		expect(formatMessage('en', 'Hi {name', { name: 'x' }, ctx('g'))).toBe('');
	});

	it('formats a number with the ICU number type', () => {
		expect(
			formatMessage('en', '{n, number}', { n: 1234567 }, ctx('n'))
		).toBe('1,234,567');
	});

	it('formats selectordinal (1st, 2nd, 3rd in English)', () => {
		const msg =
			'{place, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}';
		expect(formatMessage('en', msg, { place: 1 }, ctx('p'))).toBe('1st');
		expect(formatMessage('en', msg, { place: 2 }, ctx('p'))).toBe('2nd');
		expect(formatMessage('en', msg, { place: 3 }, ctx('p'))).toBe('3rd');
		expect(formatMessage('en', msg, { place: 4 }, ctx('p'))).toBe('4th');
	});

	it('formats a date with the ICU date type', () => {
		const out = formatMessage(
			'en',
			'{d, date, short}',
			{ d: new Date('2024-03-15T00:00:00Z') },
			ctx('d')
		);
		// Locale-specific format, but should at least be non-empty and contain a digit.
		expect(out.length).toBeGreaterThan(0);
		expect(/\d/.test(out)).toBe(true);
	});

	it('formats currency via ICU number format', () => {
		const out = formatMessage(
			'en',
			'{amount, number, ::currency/USD}',
			{ amount: 9.99 },
			ctx('a')
		);
		expect(out).toContain('9.99');
	});

	it('handles nested plural-inside-select', () => {
		const msg =
			'{g, select, male {{n, plural, one {# guy} other {# guys}}} other {{n, plural, one {# person} other {# people}}}}';
		expect(formatMessage('en', msg, { g: 'male', n: 1 }, ctx('m'))).toBe(
			'1 guy'
		);
		expect(formatMessage('en', msg, { g: 'other', n: 5 }, ctx('m'))).toBe(
			'5 people'
		);
	});

	it('treats undefined params the same as an empty params object', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(formatMessage('en', 'Hello {name}', undefined, ctx('g'))).toBe(
			'Hello '
		);
	});
});

describe('formatMessage — time zone', () => {
	const at = { d: new Date('2026-11-05T02:00:00Z') };
	const show = (message: string) => formatMessage('en', message, at, ctx('when'));
	it("formats dates and times in the config's time zone, not the machine's", () => {
		setCurrentConfig(normalizeConfig({ locales: { en: {} }, timeZone: 'America/Los_Angeles' }));
		expect(show('{d, date, medium} {d, time, short}')).toMatch(/^Nov 4, 2026 6:00\sPM$/);
		expect(show('{d, date, ::yyyyMMdd}')).toBe('11/04/2026');
		setCurrentConfig(normalizeConfig({ locales: { en: {} }, timeZone: 'Asia/Tokyo' }));
		expect(show('{d, date, medium} {d, time, short}')).toMatch(/^Nov 5, 2026 11:00\sAM$/);
		setCurrentConfig(normalizeConfig({ locales: { en: {} } }));
		expect(show('{d, date, medium}')).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(at.d));
	});
});

describe('formatMessage — compiled messages', () => {
	it('format as intl-messageformat does, number and date skeletons included', () => {
		const params = { n: 1234.5, p: 0.256, d: new Date(2026, 0, 5, 14, 30), c: 3, g: 'a', x: 'y' };
		for (const message of [
			'{n, number, ::currency/EUR} {n, number, ::compact-short} {n, number, ::.00}',
			'{p, number, ::percent scale/100} {p, number, percent} {n, number, ::sign-always group-off}',
			'{d, date, ::yMMMdjm} {d, time, ::Hms} {d, date, full} {d, time, long}',
			'{c, plural, offset:1 =0 {none} one {# other} other {{x} and # others}}',
			'{c, selectordinal, one {#st} few {#rd} other {#th}} {g, select, a {{x}} other {}}',
			"it''s '{quoted}' <b>{x}</b> #"
		]) {
			for (const locale of ['en', 'fr', 'ar']) {
				const want = new IntlMessageFormat(message, locale, undefined, { ignoreTag: true }).format(params);
				expect(formatMessage(locale, message, params, ctx('k'))).toBe(want);
			}
		}
	});
});

describe('formatMessage — plain messages', () => {
	it('returns text without ICU syntax unchanged, apostrophes included', () => {
		for (const m of ["don't", "C'est l'heure", '#1 <b>bold</b> 100%', "a ' b"]) {
			expect(formatMessage('en', m, undefined, ctx('k'))).toBe(m);
		}
	});

	it("still runs ICU for '' escapes and placeholders", () => {
		expect(formatMessage('en', "it''s", undefined, ctx('k'))).toBe("it's");
		expect(formatMessage('en', "'{'literal'}'", undefined, ctx('k'))).toBe('{literal}');
	});
});

describe('formatMessage — locale codes and repeated diagnostics', () => {
	it('formats with a corrected tag when the code is not BCP 47 (zh_TW)', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(formatMessage('zh_TW', '{n, number}', { n: 1234.5 }, ctx('k'))).toBe(
			new Intl.NumberFormat('zh-TW').format(1234.5)
		);
		expect(warn).not.toHaveBeenCalled();
	});

	it('reports a missing param once per key and param, not on every render', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		for (let i = 0; i < 5; i++) formatMessage('en', 'Hi {name}', {}, ctx('greeting.once'));
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('does not require params that only appear in untaken select or plural branches', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const selectMsg =
			'{status, select, scheduled {Scheduled for {when, date, short}} other {Not scheduled}}';
		expect(formatMessage('en', selectMsg, { status: 'draft' }, ctx('status'))).toBe(
			'Not scheduled'
		);
		const pluralMsg = '{count, plural, =0 {Empty cart} other {{user} has # items}}';
		expect(formatMessage('en', pluralMsg, { count: 0 }, ctx('cart'))).toBe('Empty cart');
		expect(warn).not.toHaveBeenCalled();

		// When the branch IS taken, a missing param inside it is still reported (and a missing date
		// still blanks the message).
		expect(formatMessage('en', selectMsg, { status: 'scheduled' }, ctx('status'))).toBe('');
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain('when');
	});
});
