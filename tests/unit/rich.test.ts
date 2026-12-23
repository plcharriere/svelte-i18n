import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearDictionaryCache, primeDictionary } from '../../src/lib/dictionary.ts';
import { clearIcuCache, formatMessage } from '../../src/lib/icu.ts';
import { clearReportedWarnings } from '../../src/lib/warnings.ts';
import Rich from '../fixtures/Rich.svelte';

const warnings: string[] = [];

function setup(texts: Record<string, string>, strict = false) {
	setCurrentConfig(normalizeConfig({ locales: { en: { load: async () => ({}) } }, strict }));
	primeDictionary('en', texts);
}

/** What `<T>` renders on the server, without Svelte's hydration comments. */
function show(message: string, params?: Record<string, unknown>, snippets = true): string {
	setup({ m: message });
	const { body } = render(Rich, { props: { k: 'm', params, snippets } });
	return body.replace(/<!--.*?-->/g, '').replace(/^<p>\s*|\s*<\/p>$/g, '');
}

beforeEach(() => {
	clearDictionaryCache();
	clearIcuCache();
	warnings.length = 0;
	vi.spyOn(console, 'warn').mockImplementation((message: string) => void warnings.push(message));
});

describe('<T>', () => {
	it("shows each tag through the page's snippet, wherever the message puts it", () => {
		expect(show('I accept the <terms>terms</terms>.')).toBe('I accept the <a href="/terms">terms</a>.');
		expect(show('<terms>Die AGB</terms> akzeptiere ich')).toBe('<a href="/terms">Die AGB</a> akzeptiere ich');
		expect(warnings).toEqual([]);
	});

	it('shows simple formatting by itself, without snippets', () => {
		expect(show('<b>a</b> <i>b</i> <strong>c</strong> <em>d</em>', undefined, false)).toBe(
			'<b>a</b> <i>b</i> <strong>c</strong> <em>d</em>'
		);
		expect(warnings).toEqual([]);
	});

	it('takes line breaks and empty tags as HTML and Svelte write them', () => {
		for (const br of ['<br>', '<br/>', '<br />', '<br></br>']) {
			expect(show(`a${br}b`, undefined, false)).toMatch(/^a<br\/?>b$/);
		}
		expect(show('Click <icon/> to save, <icon /> again')).toBe('Click <svg></svg> to save, <svg></svg> again');
	});

	it('formats params, plurals and nested tags', () => {
		const message = '<terms>{name} has <b>{count, plural, one {# <i>item</i>} other {# items}}</b></terms>';
		expect(show(message, { name: 'Ann', count: 1 })).toBe(
			'<a href="/terms">Ann has <b>1 <i>item</i></b></a>'
		);
		expect(show(message, { name: 'Ann', count: 3 })).toBe('<a href="/terms">Ann has <b>3 items</b></a>');
	});

	it('never takes a param for a tag', () => {
		const evil = '<img src=x onerror=alert(1)><b>x</b>';
		expect(show('Hi {name}, <b>{name}</b>', { name: evil })).toBe(
			'Hi &lt;img src=x onerror=alert(1)>&lt;b>x&lt;/b>, <b>&lt;img src=x onerror=alert(1)>&lt;b>x&lt;/b></b>'
		);
		// Shaped like what the formatter makes of a tag, as JSON from a request could be.
		expect(show('Hi {name}', { name: { name: 'b', children: ['x'] } })).toBe('Hi [object Object]');
		expect(show('Hi {name}', { name: ['a', 'b'] })).toBe('Hi a,b');
	});

	it('keeps a param and a tag of the same name apart', () => {
		expect(show('<b>{b}</b> <terms>{terms}</terms>', { b: 'bold', terms: 'T&C' })).toBe(
			'<b>bold</b> <a href="/terms">T&amp;C</a>'
		);
	});

	it('reads the apostrophe before a tag as one, unless it opens a quote', () => {
		expect(show("J'aime l'<b>été</b> et l'<terms>hiver</terms>")).toBe(
			`J'aime l'<b>été</b> et l'<a href="/terms">hiver</a>`
		);
		expect(show("<b>l'</b>été, d'<br>ici")).toMatch(/^<b>l'<\/b>été, d'<br\/?>ici$/);
		expect(show("l''<b>été</b>")).toBe("l'<b>été</b>");
		expect(show("Type '<b>' here")).toBe('Type &lt;b> here');
	});

	it('leaves a `<` that opens no tag alone', () => {
		expect(show('1 < 2 & 3 > 2')).toBe('1 &lt; 2 &amp; 3 > 2');
		expect(show('plain')).toBe('plain');
	});

	it('shows the content of a tag it has no snippet for, and says so once', () => {
		expect(show('See the <terms>terms</terms> <x><b>now</b></x>', undefined, false)).toBe('See the terms <b>now</b>');
		show('See the <terms>terms</terms> <x><b>now</b></x>', undefined, false);
		expect(warnings.filter((w) => w.includes('missing-tag'))).toHaveLength(2);
		expect(warnings[0]).toMatch(/missing-tag: <T key="m"> has no snippet for the <terms>/);
		setup({ m: '<y>a</y>' }, true);
		expect(() => render(Rich, { props: { k: 'm', snippets: false } }).body).toThrow(/missing-tag/);
	});

	it('reports a missing param and a missing key as t() does', () => {
		expect(show('<b>{name}</b> {when, date}!', { when: 0 })).toMatch(/^<b><\/b> .+!$/);
		expect(warnings.at(-1)).toMatch(/missing-param: Missing param "name"/);
		setup({});
		expect(render(Rich, { props: { k: 'nope' } }).body).not.toContain('nope');
		expect(warnings.at(-1)).toMatch(/missing-key/);
	});

	it('shows a message it cannot read as plain text, and says so', () => {
		for (const [message, text] of [
			['{n} <b>open', '2 &lt;b>open'],
			['if a<b and c>d', 'if a&lt;b and c>d'],
			['<a href="/x">{n}</a>', '&lt;a href="/x">2&lt;/a>'],
			['<b>{n, plural, one {x}}</b>', '&lt;b>{n, plural, one {x}}&lt;/b>']
		]) {
			clearReportedWarnings();
			expect(show(message, { n: 2 })).toBe(text);
			expect(warnings.splice(0)).toEqual([expect.stringMatching(/icu-error/)]);
		}
	});

	it('takes only the snippets it was given: every object has a `toString`', () => {
		for (const tag of ['toString', 'valueOf', 'constructor', 'hasOwnProperty']) {
			expect(show(`a <${tag}>b</${tag}>`)).toBe('a b');
			expect(warnings.splice(0)).toEqual([expect.stringMatching(/missing-tag/)]);
		}
	});

	it('only asks for the params of the branch it shows, tags or not', () => {
		show('<b>{n, plural, one {only {name}} other {many}}</b>', { n: 2 });
		expect(warnings).toEqual([]);
		show('<b>{n, plural, one {only {name}} other {many}}</b>', { n: 1 });
		expect(warnings).toHaveLength(1);
	});

	it('leaves tags as text in t()', () => {
		show('{n} <b>x</b>', { n: 1 });
		expect(formatMessage('en', '{n} <b>x</b><br>', { n: 1 }, { key: 'm' })).toBe('1 <b>x</b><br>');
	});
});
