import { describe, expect, it } from 'vitest';
import { parse } from 'svelte/compiler';
import { collectNames, readSource, scanKeys } from '../../src/lib/scan.ts';

const IMPORT = "<script>import { T } from '../i18n';</script>\n";

/** What the scanner reads in a component, and in the other files that give `T` its names. */
function scan(markup: string, { script = IMPORT, others = [] as string[], foreign = [] as string[] } = {}) {
	const source = readSource(script + markup, true);
	const names = collectNames([source, ...others.map((src) => readSource(src, false))]);
	const { keys, tagged, dynamic } = scanKeys(source, names, () => false, (module) => foreign.includes(module));
	expect([...tagged].every((key) => keys.has(key))).toBe(true);
	return { keys: [...keys].sort(), dynamic: dynamic.map((d) => d.what) };
}

describe('the keys of <T>', () => {
	it('reads the forms a literal key takes', () => {
		for (const tag of [
			'<T key="a.b" />',
			"<T key='a.b'></T>",
			'<T key=a.b />',
			'<T key={"a.b"} />',
			'<T key={`a.b`}/>',
			'<T key="{\'a.b\'}" />',
			"<T\n\tparams={{ n: list.filter((x) => x > 1).length, s: '}' }}\n\tkey = 'a.b'\n>",
			'<T title="1 > 0" {n} {...rest} key="a.b">{#snippet x(c)}{@render c()}{/snippet}</T>',
			'<T key={(\'a.b\' as Key)} />'
		]) {
			expect(scan(tag), tag).toEqual({ keys: ['a.b'], dynamic: [] });
		}
	});

	it('reads ternaries and prefixes, as for t()', () => {
		expect(scan("<T key={ok ? 'a.yes' : 'a.no'} />")).toEqual({ keys: ['a.no', 'a.yes'], dynamic: [] });
		expect(scan('<T key={`errors.${code}`} />').keys).toEqual(['errors.*']);
		expect(scan('<T key="errors.{code}" />').keys).toEqual(['errors.*']);
	});

	it("reports a key it can't read", () => {
		for (const tag of ['<T key={k} />', '<T {key} />', '<T {...props} />', '<T key="a.b" {...props} />', '<T key="{a}{b}" />']) {
			expect(scan(tag).dynamic, tag).toEqual(['<T …>']);
		}
	});

	it('follows the names T is given', () => {
		const others = ['export const { t, T: Text } = createI18n({});', 'export const i18n = createI18n({});'];
		const script = "<script>import { Text as Rich } from '../i18n'; import { i18n } from '../app';</script>";
		expect(scan('<Rich key="a.b" /><i18n.T key="c.d" />', { script, others }).keys).toEqual(['a.b', 'c.d']);
		expect(scan('<Rich key={k} /><i18n.T key={k} />', { script, others }).dynamic).toEqual(['<Rich …>', '<i18n.T …>']);
	});

	it('reports a T handed to something else', () => {
		expect(scan('<Card title={T} />').dynamic).toEqual(['T']);
		expect(scan('<svelte:component this={T} key="a.b" />').dynamic).toEqual(['T']);
		expect(scan('<Card {T} />').dynamic).toEqual(['T']);
	});

	it("isn't confused by another library's T, by types, or by comments", () => {
		const script = "<script lang=\"ts\">import { T } from '@threlte/core'; const f = <T,>(x: T) => x;</script>";
		expect(scan('<T.Mesh position={p} /><T is={mesh} {...props} /><Card {T} />', { script, foreign: ['@threlte/core'] })).toEqual({
			keys: [],
			dynamic: []
		});
		const types = "<script lang=\"ts\">import type { T } from './types'; import { type T as U } from './types'; let a: T, b: Array<U>;</script>";
		expect(scan('<p>a <T b</p>', { script: types })).toEqual({ keys: [], dynamic: [] });
		expect(scan('<!-- <T key="a.b" /> --><p>x</p>')).toEqual({ keys: [], dynamic: [] });
	});
});

it('reads the same `key` as Svelte, on generated tags', () => {
	let seed = 7;
	const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
	const pick = <X>(xs: X[]): X => xs[Math.floor(rand() * xs.length)];
	const other = () =>
		pick([
			'n', 'n={1}', 'title="a > b"', "title='it\"s'", 'title="x {a > b ? "}" : \'{\'} y"', '{n}', 'data-key="no.key"',
			'params={{ n: { m: 1 }, s: "}>" }}', 'on={() => { if (a > b) { c(`${d}}`); } }}', 'r={/[}>"]/.test(a)}', "keys='no.key'", 'x=y', 'monkey="no.key"'
		]);
	const key = () => pick(['key="a.b"', "key='a.b'", 'key=a.b', 'key={"a.b"}', 'key={`a.b`}', 'key = "a.b"', "key={'a.b'}"]);
	const space = () => pick([' ', '\n\t', '  ']);
	let checked = 0;
	for (let i = 0; i < 4000; i++) {
		const attributes = Array.from({ length: Math.floor(rand() * 4) }, other);
		attributes.splice(Math.floor(rand() * (attributes.length + 1)), 0, key());
		const tag = `<T${space()}${attributes.join(space())}${pick([' />', '></T>', '>text</T>'])}`;
		try {
			parse(tag, { modern: true });
		} catch {
			continue; // the same attribute twice
		}
		checked++;
		expect(scan(tag), tag).toEqual({ keys: ['a.b'], dynamic: [] });
	}
	expect(checked).toBeGreaterThan(2000);
});
