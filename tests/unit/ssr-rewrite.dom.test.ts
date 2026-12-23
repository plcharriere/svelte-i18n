import { expect, it } from 'vitest';
import { normalizeConfig } from '../../src/lib/config.ts';
import { isExternalRel, localizeLink } from '../../src/lib/path-locale.ts';
import { rewriteLinks } from '../../src/lib/ssr-rewrite.ts';

// Differential test: the server rewrites links with regular expressions over the rendered HTML.
// On generated markup, the result must be what a DOM parser gives: each `<a href>` / `<form action>`
// localized by the shared rule, everything else untouched.
function rng(seed: number) {
	return () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 0x100000000;
	};
}

const config = normalizeConfig({
	mode: 'path',
	defaultLocale: 'en',
	locales: { en: {}, fr: {}, es: {} }
});

const HREFS = [
	'/',
	'/cart',
	'/cart?x=1&amp;y=2#top',
	'/fr/cart',
	'/es',
	'/en/x',
	'https://x.test/a',
	'//cdn.test/x',
	'#h',
	'?q=1',
	'',
	"/l'equipe",
	'/a b',
	'/caf%C3%A9'
];
const TITLES = [
	'plain',
	"see href='/fake' here",
	'a &gt; b',
	"rel='external'",
	'download',
	'data-i18n-href',
	'x = &quot;y&quot;',
	"it's"
];

function generate(rand: () => number): string {
	const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
	const attr = (): string => {
		const r = rand();
		if (r < 0.2) return ` class="${pick(['a', 'b c', 'svelte-x1 link'])}"`;
		if (r < 0.35) return ` title="${pick(TITLES)}"`;
		if (r < 0.45) return ` data-tip='${pick(['x', 'say &quot;hi&quot;', 'href=&quot;/q&quot;'])}'`;
		if (r < 0.52) return pick([' download', ' download="f.zip"', ' DOWNLOAD']);
		if (r < 0.6) {
			return ` rel="${pick(['noopener', 'external', 'nofollow EXTERNAL', 'no-external', 'external-link'])}"`;
		}
		if (r < 0.66) return pick([' hidden', ' aria-current="page"', ' data-sveltekit-preload-data="hover"']);
		if (r < 0.7) return pick([' data-download="1"', ' data-rel="external"', ' data-href="/nope"']);
		if (r < 0.74) return pick([" title=don't", ' data-x=a=b', ' rel=external', ' title="<a <b"']);
		return '';
	};
	const node = (depth: number): string => {
		const r = rand();
		if (r < 0.3) {
			const q = rand() < 0.8 ? '"' : "'";
			const href = q === "'" ? pick(HREFS).replace(/'/g, '&#39;') : pick(HREFS);
			const before = attr() + attr();
			const r = rand();
			// Unquoted where happy-dom reads it as browsers do (it stops at `=` and drops a last `/`).
			const bare = /[\s"'>=]|^$|\/$/.test(href) ? undefined : ` href=${href}`;
			const hrefAttr = r < 0.08 ? '' : r < 0.2 && bare ? bare : ` href=${q}${href}${q}`;
			return `<a${before}${hrefAttr}${attr()}>link</a>`;
		}
		if (r < 0.38) {
			const action = pick(['/search', '?/act', '/fr/search', '']);
			return `<form${attr()} action="${action}" method="post"${attr()}><input name="q"><button${attr()} formaction="${pick(['/search?/a', '?/b', '/es/x', ''])}"${attr()}>go</button></form>`;
		}
		if (r < 0.46) return pick(['<!--[-->', '<!--]-->', '<!---->', '<!--[-1-->', '<!--x4ohcf-->']);
		if (r < 0.5) return `<!-- note <a href="/in-comment">c</a> -->`;
		if (r < 0.54) return `<script>var s = '<a href="/in-script">s</a>'; if (a<b) {}</script>`;
		if (r < 0.57) return `<style>a[href="/x"] > b { color: red }</style>`;
		if (r < 0.6) return `<textarea>&lt;a href="/in-textarea"&gt;</textarea>`;
		if (r < 0.64) return `<abbr title="x">a</abbr><area href="/map"><link rel="icon" href="/favicon.svg">`;
		if (r < 0.8 && depth < 3) return `<div${attr()}>${node(depth + 1)}${node(depth + 1)}</div>`;
		if (r < 0.86) return `<svg viewBox="0 0 1 1"><a href="${pick(HREFS)}"><text>t</text></a></svg>`;
		return `<p>${pick(['text', 'a &lt; b', 'Don&#39;t'])}</p>`;
	};
	let html = '';
	for (let i = 0; i < 6; i++) html += node(0) + '\n';
	return html;
}

const elements = (html: string) => [
	...new DOMParser()
		.parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html')
		.querySelectorAll('a, form, button')
];

it('rewrites links as a DOM parser reads them, on generated markup', () => {
	const failures: string[] = [];
	for (let seed = 1; seed <= 300 && failures.length < 3; seed++) {
		const rand = rng(seed);
		const html = generate(rand);
		const locale = rand() < 0.5 ? 'fr' : 'es';
		const out = rewriteLinks(html, locale, config, `/${locale}/page`);
		const before = elements(html);
		const after = elements(out);
		if (before.length !== after.length) {
			failures.push(`seed ${seed}: ${before.length} elements became ${after.length}\n${html}\n${out}`);
			continue;
		}
		for (let i = 0; i < before.length; i++) {
			const el = before[i];
			const got = after[i];
			const anchor = el.localName === 'a';
			const name = anchor ? 'href' : el.localName === 'form' ? 'action' : 'formaction';
			const marker = `data-i18n-${name}`;
			const value = el.getAttribute(name);
			const file =
				anchor && (el.getAttribute('download') !== null || isExternalRel(el.getAttribute('rel')));
			const next = value !== null && !file ? localizeLink(value, null, locale, config) : undefined;
			const localized = next && next.original !== null ? next : undefined;
			const others = (e: Element) =>
				[...e.attributes]
					.filter((a) => a.name !== name && a.name !== marker)
					.map((a) => `${a.name}=${a.value}`)
					.join('|');
			if (
				got.getAttribute(name) !== (localized ? localized.value : value) ||
				got.getAttribute(marker) !== (localized ? localized.original : null) ||
				others(got) !== others(el)
			) {
				failures.push(`seed ${seed}: ${el.outerHTML}\nbecame ${got.outerHTML}\nin\n${html}`);
				break;
			}
		}
	}
	expect(failures).toEqual([]);
});
