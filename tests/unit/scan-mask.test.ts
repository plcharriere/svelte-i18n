import { parse } from 'svelte/compiler';
import { expect, it } from 'vitest';
import { collectNames, readSource, scanKeys } from '../../src/lib/scan.ts';

// Differential test: the scanner tells code from comments and text without a parser. On generated
// components, every identifier Svelte's compiler finds must be code for the scanner too: one taken
// for text could hide a `t()` call, whose keys would then be missing in the browser.
let seed = 1;
const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];

function expr(depth = 0): string {
	if (depth > 2 || rand() < 0.3) {
		return pick(['t(k)', 'a', "t('x')", '1', "'it\\'s'", '"q"', 'o.t', '/[\'"{}/]/.test(a)', '/a\\/b/g', '`p`', 'i']);
	}
	const e = () => expr(depth + 1);
	return pick([
		() => `${e()} / ${e()}`,
		() => `(${e()}) / 2`,
		() => `${e()} ? ${e()} : ${e()}`,
		() => `f(${e()}, ${e()})`,
		() => `\`x \${${e()}} y{ \${${e()}}\``,
		() => `({ a: ${e()} }).a`,
		() => `[${e()}, ${e()}]`,
		() => `((t) => ${e()})(1)`,
		() => `!${pick(['a', '/x/.test(a)'])}`,
		() => `a! / ${e()}`,
		() => 'i++ / 2',
		() => `/* ${pick(["it's", 't(z)', '/'])} */ ${e()}`
	])();
}

const text = () =>
	pick(["Don't (ever)", 'a // b', '/* no */', '1/2', '"quoted', 'press t (or T)', 'http://x.y/z', '`', 'plain']);

function node(depth = 0): string {
	if (depth > 2) return text();
	const n = () => node(depth + 1);
	return pick([
		() => `<p>${text()}${n()}</p>`,
		() => `{${expr()}}`,
		() => `{#if ${expr()}}${n()}{:else if ${expr()}}${n()}{:else}${n()}{/if}`,
		() => `{#each xs as t (t)}${n()}{/each}`,
		() => `<!-- ${pick(["it's {t(q)}", '<script>', '{'])} -->`,
		() => `<a href="/x/{${expr()}}/y" title='${pick(['a // b', 'x'])}' class={${expr()}}>${n()}</a>`,
		() => `<StyledCard {a}>${n()}</StyledCard>`,
		() => `<ScriptTag b={${expr()}} />`,
		() => `<style-switcher>${n()}</style-switcher>`,
		() => `{@html ${expr()}}`,
		() => `<button onclick={() => { ${expr()}; }}>${text()}</button>`,
		() => `{#await ${expr()} then v}${n()}{/await}`,
		text
	])();
}

function script(): string {
	const line = (i: number) =>
		pick([
			() => `const v${i} = ${expr()};`,
			() => "// it's t(c) / x",
			() => `/* \` */ let w${i} = ${expr()}`,
			() => `function g${i}(t: number): number { return t / 2; }`,
			() => "if (a) /x'/.test(a);"
		])();
	return `<script lang="ts"${pick(['', ' generics="T extends A<B>"'])}>\n${[0, 1, 2, 3].map(line).join('\n')}\n</script>\n`;
}

it("takes for code every identifier Svelte's compiler finds", () => {
	const hidden: string[] = [];
	let checked = 0;
	for (let i = 0; i < 1500 && hidden.length < 3; i++) {
		const src = (rand() < 0.8 ? script() : '') + node() + node() + node();
		let ast: ReturnType<typeof parse>;
		try {
			ast = parse(src, { modern: true }) as never;
		} catch {
			continue; // the generator made something Svelte rejects
		}
		const { code } = readSource(src, true);
		const seen = new Set<object>();
		const walk = (x: unknown): void => {
			if (!x || typeof x !== 'object' || seen.has(x)) return;
			seen.add(x);
			const { type, name, start } = x as { type?: string; name?: string; start?: number };
			if (type === 'Identifier' && name && start !== undefined && src.startsWith(name, start)) {
				checked++;
				if (!code.startsWith(name, start)) hidden.push(`${name} at ${start} in ${src}`);
			}
			for (const [key, value] of Object.entries(x)) if (key !== 'loc' && key !== 'css') walk(value);
		};
		walk(ast);
	}
	expect(hidden).toEqual([]);
	expect(checked).toBeGreaterThan(10000);
});

it('counts what each {…} does with t, whatever surrounds it', () => {
	// Each piece, and how many times it hands `t` on.
	const pieces: [markup: string, handedOn: number][] = [
		["{t('a.b')}", 0],
		["{ok ? t('a.b') : name}", 0],
		["{ok ? t('a.b') : t('a.b')}", 0],
		['{menu(t)}', 1],
		['{ok ? menu(t) : name}', 1],
		['<A {t} />', 1],
		['<A label={t} />', 1],
		['<A render={row => row.name} />', 0],
		['<A render={(row: Row): string => row.name} />', 0],
		['<A css={(t) => 1 - t} />', 0],
		['<A css={t => t * 2} />', 0],
		['<A {name} {...rest} title="(x): {name}" />', 0],
		['<button onclick={() => { open(name); }}>(a) : b => c</button>', 0],
		['{@render row(name)}', 0],
		['plain (text): here', 0]
	];
	const piece = (depth: number): [string, number] => {
		if (depth > 2 || rand() < 0.6) return pick(pieces);
		const [[a, m], [b, n]] = [piece(depth + 1), piece(depth + 1)];
		return [
			pick([
				`{#if ok}${a}{:else}${b}{/if}`,
				`{#if f(ok)}${a}{:else if g(ok)}${b}{/if}`,
				`{#each rows as row (row.id)}${a}{:else}${b}{/each}`,
				`{#await load(name)}${a}{:then rows}${b}{/await}`,
				`<p class="x">${a}</p>\n${b}`
			]),
			m + n
		];
	};
	const i18n = readSource('export const { t } = createI18n({});', false);
	for (let i = 0; i < 3000; i++) {
		const parts = [piece(0), piece(0), piece(0)];
		const src = `<script lang="ts">import { t } from './i18n';</script>\n${parts.map(([markup]) => markup).join('')}`;
		const source = readSource(src, true);
		const { keys, dynamic } = scanKeys(source, collectNames([source, i18n]), () => false);
		expect(dynamic.map((d) => d.what), src).toEqual(Array(parts.reduce((sum, [, n]) => sum + n, 0)).fill('t'));
		expect([...keys], src).toEqual(src.includes("'a.b'") ? ['a.b'] : []);
	}
});
