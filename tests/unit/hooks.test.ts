import type { Cookies, RequestEvent } from '@sveltejs/kit';
import type { ResolveOptions } from '@sveltejs/kit/hooks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import {
	clearDictionaryCache,
	getCachedDictionary,
	primeDictionary
} from '../../src/lib/dictionary.ts';
import { createI18nHandle, getI18nPageData, withLocale } from '../../src/lib/hooks.ts';
import { getCurrentLocale, localizeHref } from '../../src/lib/locale.ts';
import { HELD_HEADER, textsOf } from '../../src/lib/shared-texts.ts';
import { t } from '../../src/lib/t.svelte.ts';
import { translator } from '../../src/lib/translator.ts';
import type { I18nPageData } from '../../src/lib/types.ts';

function makeCookies(initial: Record<string, string> = {}): Cookies {
	const store = new Map(Object.entries(initial));
	const set: Array<{ name: string; value: string; opts: unknown }> = [];
	const cookies = {
		get: (name: string) => store.get(name),
		set: (name: string, value: string, opts: unknown) => {
			store.set(name, value);
			set.push({ name, value, opts });
		},
		getAll: () => [...store].map(([name, value]) => ({ name, value })),
		delete: (name: string) => store.delete(name),
		serialize: () => ''
	} as unknown as Cookies;
	(cookies as unknown as { __set: typeof set }).__set = set;
	return cookies;
}

function makeEvent(
	url: string,
	overrides: {
		routeId?: string | null;
		cookies?: Cookies;
		headers?: Record<string, string>;
	} = {}
): RequestEvent {
	const u = new URL(url);
	return {
		url: u,
		cookies: overrides.cookies ?? makeCookies(),
		request: new Request(url, {
			headers: overrides.headers ?? {}
		}),
		locals: {},
		route: { id: overrides.routeId ?? '/' }
	} as unknown as RequestEvent;
}

/** What SvelteKit does to `event.url` while prerendering (`disable_search`). */
function disableSearch(url: URL): void {
	for (const property of ['search', 'searchParams']) {
		Object.defineProperty(url, property, {
			get() {
				throw new Error(`Cannot access url.${property} on a page with prerendering enabled`);
			}
		});
	}
}

async function callHandle(
	event: RequestEvent,
	body = '<!doctype html><html><head></head><body></body></html>'
): Promise<{
	response: Response;
	transformedHtml?: string;
	resolveCalled: boolean;
	options?: ResolveOptions;
}> {
	let resolveCalled = false;
	let options: ResolveOptions | undefined;
	let transformedHtml: string | undefined;
	const handle = createI18nHandle();
	const response = await handle({
		event,
		resolve: (async (evt, opts) => {
			resolveCalled = true;
			options = opts;
			let out = body;
			if (opts?.transformPageChunk) {
				const result = opts.transformPageChunk({
					html: out,
					done: true
				} as Parameters<NonNullable<ResolveOptions['transformPageChunk']>>[0]);
				if (typeof result === 'string') out = result;
			}
			transformedHtml = out;
			return new Response(out, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			});
		}) as Parameters<typeof handle>[0]['resolve']
	});
	return { response, transformedHtml, resolveCalled, options };
}

beforeEach(() => {
	clearDictionaryCache();
});

// Prime the standard locales so loadChain doesn't try to call loaders.
function primeStandardDicts() {
	primeDictionary('en', { hello: 'Hello' });
	primeDictionary('fr', { hello: 'Bonjour' });
	primeDictionary('en-GB', { hello: 'Hello (UK)' });
}

describe('createI18nHandle — path mode', () => {
	function setPathConfig(
		opts: { defaultLocalePath?: 'redirect' | 'allow' | '404' } = {}
	) {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				defaultLocalePath: opts.defaultLocalePath,
				locales: { en: {}, fr: {}, 'en-GB': { parent: 'en' } }
			})
		);
		primeStandardDicts();
	}

	it('308-redirects non-GET requests so form actions keep their method and body', async () => {
		setPathConfig();
		const event = makeEvent('http://x/en/login?/signin');
		(event as unknown as { request: Request }).request = new Request('http://x/en/login?/signin', {
			method: 'POST'
		});
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(false);
		expect(response.status).toBe(308);
		expect(response.headers.get('location')).toBe('/login?/signin');
	});

	it('301-redirects /en/about → /about by default', async () => {
		setPathConfig();
		const event = makeEvent('http://x/en/about');
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(false);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/about');
	});

	it('preserves query string on redirect', async () => {
		setPathConfig();
		const event = makeEvent('http://x/en/about?ref=foo');
		const { response } = await callHandle(event);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/about?ref=foo');
	});

	it('redirects /en/ → / (root)', async () => {
		setPathConfig();
		const event = makeEvent('http://x/en/');
		const { response } = await callHandle(event);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/');
	});

	it('redirects while prerendering, where SvelteKit makes url.search throw', async () => {
		setPathConfig();
		const event = makeEvent('http://x/en/about');
		disableSearch(event.url);
		const { response } = await callHandle(event);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/about');
	});

	it('does NOT redirect non-default-locale prefixes', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(true);
		expect(response.status).toBe(200);
	});

	it("with defaultLocalePath: 'allow', /en/about renders", async () => {
		setPathConfig({ defaultLocalePath: 'allow' });
		const event = makeEvent('http://x/en/about');
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(true);
		expect(response.status).toBe(200);
	});

	it("with defaultLocalePath: '404', /en/about returns 404", async () => {
		setPathConfig({ defaultLocalePath: '404' });
		const event = makeEvent('http://x/en/about');
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(false);
		expect(response.status).toBe(404);
	});

	it('substitutes %locale% and %dir% placeholders in the rendered HTML', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const { transformedHtml } = await callHandle(
			event,
			'<!doctype html><html lang="%locale%" dir="%dir%"><head></head><body></body></html>'
		);
		expect(transformedHtml).toContain('lang="fr"');
		expect(transformedHtml).toContain('dir="ltr"');
		expect(transformedHtml).not.toContain('%locale%');
		expect(transformedHtml).not.toContain('%dir%');
	});

	it('rewrites unprefixed internal anchors and leaves the rest alone', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const html = `<a href="/cart">x</a>
<a href="/fr/already">x</a>
<a href="//cdn.example.com/x">x</a>
<a href="https://other.com/y">x</a>`;
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain('href="/fr/cart"');
		expect(transformedHtml).toContain('href="/fr/already"');
		expect(transformedHtml).not.toContain('/fr/fr/already');
		expect(transformedHtml).toContain('href="//cdn.example.com/x"');
		expect(transformedHtml).toContain('href="https://other.com/y"');
	});

	it('only rewrites <a> tags — not <link>, <area>, <base>', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const html = `<link rel="icon" href="/favicon.svg">
<link rel="manifest" href="/site.webmanifest">
<area href="/map" shape="rect">
<abbr title="x" href="/nope">x</abbr>
<a class="nav" href="/cart">x</a>`;
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain('<link rel="icon" href="/favicon.svg">');
		expect(transformedHtml).toContain('<link rel="manifest" href="/site.webmanifest">');
		expect(transformedHtml).toContain('<area href="/map"');
		expect(transformedHtml).toContain('href="/nope"');
		expect(transformedHtml).toContain(
			'<a class="nav" href="/fr/cart" data-i18n-href="/cart">'
		);
	});

	it('localizes the home link as /fr, keeps query + hash, and handles > in attributes', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const html = `<a href="/">home</a>
<a href="/?q=1#top">q</a>
<a title="a > b" href="/cart">c</a>
<a href='/single'>s</a>
<a href="/fr?x=1">explicit</a>`;
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain('<a href="/fr" data-i18n-href="/">');
		expect(transformedHtml).toContain('<a href="/fr?q=1#top" data-i18n-href="/?q=1#top">');
		expect(transformedHtml).toContain('<a title="a > b" href="/fr/cart" data-i18n-href="/cart">');
		expect(transformedHtml).toContain("<a href='/fr/single' data-i18n-href='/single'>");
		expect(transformedHtml).toContain('<a href="/fr?x=1">explicit</a>');
	});

	it('does not corrupt other attributes, skips uppercase EXTERNAL/DOWNLOAD, and skips scripts/comments/textarea', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const html = [
			`<a title="see href='/fake'" href="/real">a</a>`,
			`<a data-tip="rel='external'" href="/ok">b</a>`,
			`<a data-note="data-i18n-href" href="/ok2">c</a>`,
			`<a rel="nofollow EXTERNAL" href="/admin">d</a>`,
			`<a DOWNLOAD href="/brochure.pdf">e</a>`,
			`<script>const tpl = '<a href="/in-script">s</a>';</script>`,
			`<textarea><a href="/in-textarea">t</a></textarea>`,
			`<!-- <a href="/in-comment">c</a> -->`
		].join('\n');
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain(
			`<a title="see href='/fake'" href="/fr/real" data-i18n-href="/real">a</a>`
		);
		expect(transformedHtml).toContain(
			`<a data-tip="rel='external'" href="/fr/ok" data-i18n-href="/ok">b</a>`
		);
		expect(transformedHtml).toContain(
			`<a data-note="data-i18n-href" href="/fr/ok2" data-i18n-href="/ok2">c</a>`
		);
		expect(transformedHtml).toContain(`<a rel="nofollow EXTERNAL" href="/admin">d</a>`);
		expect(transformedHtml).toContain(`<a DOWNLOAD href="/brochure.pdf">e</a>`);
		expect(transformedHtml).toContain(
			`<script>const tpl = '<a href="/in-script">s</a>';</script>`
		);
		expect(transformedHtml).toContain(`<textarea><a href="/in-textarea">t</a></textarea>`);
		expect(transformedHtml).toContain(`<!-- <a href="/in-comment">c</a> -->`);
	});

	it('localizes <form action> and skips download / rel=external anchors', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const html = `<form method="POST" action="/login?/signin"></form>
<form action="?/relative"></form>
<a href="/brochure.pdf" download>pdf</a>
<a href="/files/x.zip" download="x.zip">zip</a>
<a href="/admin" rel="external noopener">admin</a>
<a href="/kept" rel="no-external external-link">kept</a>
<a href="/docs" title="download docs">docs</a>`;
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain(
			'<form method="POST" action="/fr/login?/signin" data-i18n-action="/login?/signin">'
		);
		expect(transformedHtml).toContain('<form action="?/relative">');
		expect(transformedHtml).toContain('<a href="/brochure.pdf" download>');
		expect(transformedHtml).toContain('<a href="/files/x.zip" download="x.zip">');
		expect(transformedHtml).toContain('<a href="/admin" rel="external noopener">');
		// Only the whole `external` token counts, as on the client.
		expect(transformedHtml).toContain('href="/fr/kept" data-i18n-href="/kept"');
		expect(transformedHtml).toContain('href="/fr/docs" data-i18n-href="/docs"');
	});

	it("localizes a button's own formaction, which wins over the form's action", async () => {
		setPathConfig();
		const run = async (html: string) => (await callHandle(makeEvent('http://x/fr/form'), html)).transformedHtml;
		expect(
			await run('<button type="submit" formaction="/form?/bad">x</button><input type="submit" formaction="../other">')
		).toBe(
			'<button type="submit" formaction="/fr/form?/bad" data-i18n-formaction="/form?/bad">x</button>' +
				'<input type="submit" formaction="/fr/other" data-i18n-formaction="/other">'
		);
		// After an attribute that needs a proper look.
		expect(await run(`<button title="a > b <a href='/x'>" FORMACTION="/save">`)).toBe(
			`<button title="a > b <a href='/x'>" formaction="/fr/save" data-i18n-formaction="/save">`
		);
		for (const same of ['<button formaction="?/bad">', '<button formaction="/es-x">'.replace('/es-x', '/fr/x'), '<button class="a" action="/x" href="/y">', '<input value="/x">', '<buttons formaction="/x">']) {
			expect(await run(same)).toBe(same);
		}
	});

	it('only touches href/action attributes inside <a>/<form> tags', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		const html = `<p>text with href="/x" inside</p>
<span data-href="/y"></span>
<formula action="/z"></formula>
<a\nhref="/multi-line">m</a>
<form action="/f"><a href="/inner">i</a></form>`;
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain('<p>text with href="/x" inside</p>');
		expect(transformedHtml).toContain('<span data-href="/y">');
		expect(transformedHtml).toContain('<formula action="/z">');
		expect(transformedHtml).toContain('<a\nhref="/fr/multi-line" data-i18n-href="/multi-line">');
		expect(transformedHtml).toContain('<form action="/fr/f" data-i18n-action="/f">');
		expect(transformedHtml).toContain('<a href="/fr/inner" data-i18n-href="/inner">');
	});

	it('ends raw text where a browser does: any-case end tags, `<!-->`, or the end of the document', async () => {
		setPathConfig();
		const run = async (html: string) =>
			(await callHandle(makeEvent('http://x/fr/about'), html)).transformedHtml;
		expect(await run(`<SCRIPT>'<a href="/s">'</SCRIPT><a href="/after">a</a>`)).toBe(
			`<SCRIPT>'<a href="/s">'</SCRIPT><a href="/fr/after" data-i18n-href="/after">a</a>`
		);
		// `<!-->` and `<!--->` are complete, empty comments.
		expect(await run(`<!--><a href="/a">a</a><!---><a href="/b">b</a><!-- x -->`)).toBe(
			`<!--><a href="/fr/a" data-i18n-href="/a">a</a><!---><a href="/fr/b" data-i18n-href="/b">b</a><!-- x -->`
		);
		// Never closed: everything after it is its content.
		expect(await run(`<a href="/a">a</a><!-- <a href="/b">b</a>`)).toBe(
			`<a href="/fr/a" data-i18n-href="/a">a</a><!-- <a href="/b">b</a>`
		);
		expect(await run(`<a href="/a">a</a><textarea><a href="/b">b</a>`)).toBe(
			`<a href="/fr/a" data-i18n-href="/a">a</a><textarea><a href="/b">b</a>`
		);
	});

	it('stays linear on tags that never close, even in well-formed markup (was ~2 s)', async () => {
		setPathConfig();
		const time = async (html: string) => {
			const start = performance.now();
			const { transformedHtml } = await callHandle(makeEvent('http://x/fr/about'), html);
			expect(performance.now() - start).toBeLessThan(500);
			return transformedHtml!;
		};
		// `<` is legal in an attribute value; Svelte escapes it, a `{@html}` source may not.
		const attr = `<p title="${'<a '.repeat(20000)}">x</p><a href="/x">x</a>`;
		expect(await time(attr)).toBe(attr.replace('href="/x"', 'href="/fr/x" data-i18n-href="/x"'));
		const open = '<a href="/x">x</a>' + '<a '.repeat(20000);
		expect(await time(open)).toBe(open.replace('href="/x"', 'href="/fr/x" data-i18n-href="/x"'));
		const quote = '<a href="/x">x</a>' + `<a x="`.repeat(20001) + `<a y=' `.repeat(3);
		expect(await time(quote)).toBe(quote.replace('href="/x"', 'href="/fr/x" data-i18n-href="/x"'));
	});

	it('is not misled by markup inside the attributes of other tags', async () => {
		setPathConfig();
		const run = async (html: string) => (await callHandle(makeEvent('http://x/fr/about'), html)).transformedHtml;
		const link = '<a href="/real">R</a>';
		const localized = '<a href="/fr/real" data-i18n-href="/real">R</a>';
		for (const before of [
			'<meta name="d" content="about <title> tags">',
			`<div title="<a x='1">hi</div>`,
			'<div title="<!--">x</div><p data-x="<script>">',
			`<p data-tpl="<b>x</b><a href='/in'>y</a>">`,
			`<script data-x="</script>">var s='<a href="/in">x</a>';</script>`,
			'<a href href="/second">x</a>'
		]) {
			expect(await run(before + link)).toBe(before + localized);
		}
		expect(await run('<a href=/search?q="hi">x</a>')).toBe(
			'<a href="/fr/search?q=&quot;hi&quot;" data-i18n-href="/search?q=&quot;hi&quot;">x</a>'
		);
	});

	it('localizes unquoted values, and reads <title> as text', async () => {
		setPathConfig();
		const { transformedHtml } = await callHandle(
			makeEvent('http://x/fr/about'),
			`<title><a href="/t"></title><a href=/about class=x>a</a><form action=/go></form><a title=don't href="/b">b</a>`
		);
		expect(transformedHtml).toBe(
			`<title><a href="/t"></title><a href="/fr/about" data-i18n-href="/about" class=x>a</a>` +
				`<form action="/fr/go" data-i18n-action="/go"></form><a title=don't href="/fr/b" data-i18n-href="/b">b</a>`
		);
	});

	it('stays linear on unterminated scripts, styles, textareas and comments (was ~2 s)', async () => {
		setPathConfig();
		const links = '<p>text</p><a href="/x">x</a>'.repeat(3000);
		for (const opener of ['<script ', '<style ', '<textarea ', '<!-- ']) {
			const html = (opener + 'x ').repeat(20000) + links;
			const start = performance.now();
			const { transformedHtml } = await callHandle(makeEvent('http://x/fr/about'), html);
			expect(performance.now() - start).toBeLessThan(500);
			expect(transformedHtml).toBe(html); // all of it is the first opener's content
		}
	});

	it("localizes hrefs with an apostrophe, which Svelte doesn't escape", async () => {
		setPathConfig();
		const { transformedHtml } = await callHandle(
			makeEvent('http://x/fr/about'),
			`<a href="/l'equipe">a</a><a href='/say"hi"'>b</a>`
		);
		expect(transformedHtml).toBe(
			`<a href="/fr/l'equipe" data-i18n-href="/l'equipe">a</a><a href='/fr/say"hi"' data-i18n-href='/say"hi"'>b</a>`
		);
	});

	it('does not rewrite anchors when the active locale is the default', async () => {
		setPathConfig();
		const event = makeEvent('http://x/about');
		const html = '<a href="/cart">cart</a>';
		const { transformedHtml } = await callHandle(event, html);
		expect(transformedHtml).toContain('href="/cart"');
		expect(transformedHtml).not.toContain('/en/cart');
	});

	it("runs a remote query in its page's locale, read from Referer", async () => {
		setPathConfig();
		const locale = async (headers: Record<string, string>, remote = true) => {
			const event = makeEvent('http://x/_app/remote/abc/getPosts', { routeId: null, headers });
			(event as unknown as { isRemoteRequest: boolean }).isRemoteRequest = remote;
			await callHandle(event);
			return (event.locals as { i18n: { locale: string } }).i18n.locale;
		};
		expect(await locale({ referer: 'http://x/fr/blog?page=2' })).toBe('fr');
		expect(await locale({ referer: 'http://x/blog' })).toBe('en');
		expect(await locale({ referer: 'not a url' })).toBe('en');
		expect(await locale({})).toBe('en');
		// Only for remote calls: any other request is in the locale its own URL names.
		expect(await locale({ referer: 'http://x/fr/blog' }, false)).toBe('en');
	});

	it('exposes event.locals.i18n with locale + dictionaries', async () => {
		setPathConfig();
		const event = makeEvent('http://x/fr/about');
		await callHandle(event);
		const i18n = (event.locals as { i18n: I18nPageData }).i18n;
		expect(i18n.locale).toBe('fr');
		// No plugin here, so no list of keys: every text, as one part the browser keeps.
		expect(i18n.dictionaries).toEqual({});
		expect(Object.keys(i18n.shared![0].dictionaries!)).toEqual(['fr', 'en']);
	});
});

describe('createI18nHandle — cookie mode', () => {
	function setCookieConfig() {
		setCurrentConfig(
			normalizeConfig({
				mode: 'cookie',
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		primeStandardDicts();
	}

	it('falls back to default locale when no cookie or ?lang', async () => {
		setCookieConfig();
		const event = makeEvent('http://x/about');
		await callHandle(event);
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('en');
	});

	it('reads the active locale from a cookie', async () => {
		setCookieConfig();
		const event = makeEvent('http://x/about', {
			cookies: makeCookies({ locale: 'fr' })
		});
		await callHandle(event);
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('fr');
	});

	it('?lang query overrides cookie and persists with httpOnly: false', async () => {
		setCookieConfig();
		const cookies = makeCookies();
		const event = makeEvent('http://x/about?lang=fr', { cookies });
		await callHandle(event);
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('fr');
		const set = (cookies as unknown as { __set: Array<{ name: string; opts: { httpOnly: boolean } }> })
			.__set;
		expect(set).toHaveLength(1);
		expect(set[0].name).toBe('locale');
		expect(set[0].opts.httpOnly).toBe(false);
	});

	it("leaves the cookie of a data request, which a hovered link makes too, to the browser", async () => {
		setCookieConfig();
		const saved = (event: RequestEvent) => (event.cookies as unknown as { __set: unknown[] }).__set;
		const localeOf = (event: RequestEvent) => (event.locals as { i18n: { locale: string } }).i18n.locale;
		const handle = createI18nHandle();
		const request = (url: string, kind: object, resolve: () => Promise<unknown> = async () => {}) => {
			const event = Object.assign(makeEvent(url, { cookies: makeCookies({ locale: 'en' }) }), kind);
			const response = async () => (await resolve(), new Response('ok'));
			return Promise.resolve(handle({ event, resolve: response as never })).then(() => event);
		};
		const sub = { isSubRequest: true };

		// The requests its loads make are in that locale all the same, and don't save it either.
		const inner: RequestEvent[] = [];
		const page = await request('http://x/about?lang=fr', { isDataRequest: true }, async () => {
			inner.push(await request('http://x/api', sub, async () => inner.push(await request('http://x/deep', sub))));
			inner.push(await request('http://x/api?lang=fr', sub));
		});
		expect([page, ...inner].map(localeOf)).toEqual(['fr', 'fr', 'fr', 'fr']);
		expect([page, ...inner].flatMap(saved)).toEqual([]);

		// The next request isn't concerned, and a page load still saves its own.
		expect(localeOf(await request('http://x/api', sub))).toBe('en');
		expect(saved(await request('http://x/about?lang=fr', {}))).toHaveLength(1);
	});

	it('gives the cookie the attributes of cookieOptions', async () => {
		const cookieOptions = { path: '/app', domain: 'example.com', sameSite: 'strict', maxAge: 60 } as const;
		setCurrentConfig(normalizeConfig({ mode: 'cookie', cookieOptions, locales: { en: {}, fr: {} } }));
		const event = makeEvent('http://x/about?lang=fr');
		await callHandle(event);
		const [set] = (event.cookies as unknown as { __set: Array<{ opts: object }> }).__set;
		expect(set.opts).toEqual({ ...cookieOptions, httpOnly: false });
		setCookieConfig();
	});

	it('uses the default locale while prerendering, where url.searchParams throws', async () => {
		setCookieConfig();
		const event = makeEvent('http://x/about');
		disableSearch(event.url);
		const { response } = await callHandle(event);
		expect(response.status).toBe(200);
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('en');
	});

	it('tells shared caches that the page depends on the cookie, and only pages', async () => {
		setCookieConfig();
		const { response } = await callHandle(makeEvent('http://x/about'));
		expect(response.headers.get('vary')).toBe('Cookie');
		const json = Response.json({ a: 1 });
		const out = await createI18nHandle()({ event: makeEvent('http://x/api'), resolve: (async () => json) as never });
		expect(out).toBe(json);
		// With detectLocale the page depends on the browser's languages too.
		setCurrentConfig(normalizeConfig({ mode: 'cookie', detectLocale: true, locales: { en: {}, fr: {} } }));
		const detected = makeEvent('http://x/about', { headers: { 'accept-language': 'fr-CH' } });
		expect((await callHandle(detected)).response.headers.get('vary')).toBe('Cookie, Accept-Language');
		expect((detected.locals as { i18n: { locale: string } }).i18n.locale).toBe('fr');
		expect((detected.cookies as unknown as { __set: unknown[] }).__set).toEqual([]);
		setCookieConfig();
		const own = new Response('<p>', { headers: { 'content-type': 'text/html', vary: 'Accept, cookie' } });
		const same = await createI18nHandle()({ event: makeEvent('http://x/q'), resolve: (async () => own) as never });
		expect(same.headers.get('vary')).toBe('Accept, cookie');
		// Also over a response whose headers can't be changed, such as a proxied one.
		const proxied = new Response('<p>', { headers: { 'content-type': 'text/html', vary: 'Origin', 'x-a': '1' } });
		Object.defineProperty(proxied.headers, 'append', { value: () => { throw new TypeError('immutable'); } });
		const page = await createI18nHandle()({ event: makeEvent('http://x/p'), resolve: (async () => proxied) as never });
		expect([page.headers.get('vary'), page.headers.get('x-a'), await page.text()]).toEqual(['Origin, Cookie', '1', '<p>']);
	});

	it('does NOT apply the path-mode redirect in cookie mode', async () => {
		setCookieConfig();
		const event = makeEvent('http://x/en/about');
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(true);
		expect(response.status).toBe(200);
	});
});

describe('createI18nHandle — %locale%', () => {
	it('gives <html lang> a valid language tag for a code that is not one (zh_TW)', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		setCurrentConfig(normalizeConfig({ defaultLocale: 'en', locales: { en: {}, zh_TW: { parent: 'en' } } }));
		primeStandardDicts();
		const event = makeEvent('http://x/zh_TW/about');
		const { transformedHtml } = await callHandle(event, '<html lang="%locale%"><a href="/x">x</a></html>');
		expect(transformedHtml).toBe('<html lang="zh-TW"><a href="/zh_TW/x" data-i18n-href="/x">x</a></html>');
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('zh_TW');
		warn.mockRestore();
	});
});

describe('createI18nHandle — RTL', () => {
	it('substitutes dir="rtl" and exposes rtl on event.locals.i18n', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {}, ar: { rtl: true } }
			})
		);
		primeDictionary('ar', { hello: 'مرحبا' });
		const event = makeEvent('http://x/ar/about');
		const { transformedHtml } = await callHandle(
			event,
			'<!doctype html><html lang="%locale%" dir="%dir%"><head></head><body></body></html>'
		);
		expect(transformedHtml).toContain('lang="ar"');
		expect(transformedHtml).toContain('dir="rtl"');
		expect((event.locals as { i18n: { rtl: boolean } }).i18n.rtl).toBe(true);
	});
});

describe('createI18nHandle — keyManifest pruning', () => {
	it('prunes dictionaries to the manifest keys for the matched route', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		primeDictionary('en', {
			home: { title: 'Home' },
			cart: { title: 'Cart' },
			admin: { title: 'Admin' }
		});
		primeDictionary('fr', {
			home: { title: 'Accueil' },
			cart: { title: 'Panier' },
			admin: { title: 'Admin (fr)' }
		});
		const handleFn = createI18nHandle({
			keyManifest: { routes: { '/': ['home.title', 'cart.title'] } }
		});
		const event = makeEvent('http://x/fr/', { routeId: '/' });
		await handleFn({
			event,
			resolve: (async (evt) =>
				new Response('', { status: 200 })) as Parameters<typeof handleFn>[0]['resolve']
		});
		const dicts = (
			event.locals as {
				i18n: { dictionaries: Record<string, Record<string, unknown>> };
			}
		).i18n.dictionaries;
		expect(dicts.fr).toEqual({
			home: { title: 'Accueil' },
			cart: { title: 'Panier' }
		});
		// admin.* was not in the manifest → not shipped.
		expect(dicts.fr.admin).toBeUndefined();
	});

	it('reuses the pruned result per route + locale until a dictionary changes', async () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } })
		);
		primeDictionary('en', { a: 'A', b: 'B' });
		primeDictionary('fr', { a: 'A-fr', b: 'B-fr' });
		const handleFn = createI18nHandle({ keyManifest: { routes: { '/': ['a'] } } });
		const run = async () => {
			const event = makeEvent('http://x/fr/', { routeId: '/' });
			await handleFn({
				event,
				resolve: (async () => new Response('')) as Parameters<typeof handleFn>[0]['resolve']
			});
			return (event.locals as { i18n: { dictionaries: Record<string, unknown> } }).i18n
				.dictionaries;
		};
		const first = await run();
		expect(await run()).toBe(first);
		primeDictionary('fr', { a: 'A-fr v2', b: 'B-fr' });
		const third = await run();
		expect(third).not.toBe(first);
		expect(third.fr).toEqual({ a: 'A-fr v2' });
	});

	it('keeps a bounded number of pruned results, the most recently used ones', async () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } })
		);
		primeDictionary('en', { a: 'A', b: 'B' });
		primeDictionary('fr', { a: 'A-fr', b: 'B-fr' });
		const routes: Record<string, string[]> = {};
		for (let i = 0; i < 3000; i++) routes[`/r${i}`] = ['a'];
		const handleFn = createI18nHandle({ keyManifest: { routes } });
		const visit = async (i: number) => {
			const event = makeEvent(`http://x/fr/r${i}`, { routeId: `/r${i}` });
			await handleFn({
				event,
				resolve: (async () => new Response('')) as Parameters<typeof handleFn>[0]['resolve']
			});
			return (event.locals as { i18n: { dictionaries: Record<string, unknown> } }).i18n
				.dictionaries;
		};
		// A site with thousands of routes and many locales must not keep a pruned copy of every
		// combination for the life of the process (about 75 bytes per key each).
		const first = await visit(0);
		for (let i = 1; i < 500; i++) await visit(i);
		expect(await visit(0)).toBe(first);
		// The thousand and first one takes the place of `/r1`: `/r0` was used since.
		for (let i = 500; i <= 1000; i++) await visit(i);
		expect(await visit(0)).toBe(first);
		for (let i = 1001; i < 3000; i++) await visit(i);
		const again = await visit(0);
		expect(again).not.toBe(first); // dropped since, and built again on demand
		expect(again).toEqual(first);
	});

	it('ships only what the error page uses for a URL no route matches', async () => {
		setCurrentConfig(normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } }));
		primeDictionary('en', { nav: 'Home', gone: 'Not found', admin: 'Secret' });
		primeDictionary('fr', { nav: 'Accueil', admin: 'Secret (fr)' });
		const visit = async (keyManifest: { routes: Record<string, string[]>; notFound?: string[] }) => {
			const event = makeEvent('http://x/fr/nope');
			(event as unknown as { route: { id: null } }).route = { id: null };
			await createI18nHandle({ keyManifest })({ event, resolve: (async () => new Response('')) as never });
			const { dictionaries, shared } = (event.locals as { i18n: I18nPageData }).i18n;
			return shared![0]?.dictionaries ?? dictionaries;
		};
		expect(await visit({ routes: { '/': ['nav'] }, notFound: ['gone', 'nav'] })).toEqual({
			fr: { nav: 'Accueil' },
			en: { gone: 'Not found' }
		});
		// Without that list (no plugin), every key once, without a second copy of whole dictionaries.
		expect((await visit({ routes: {} }) as { fr: unknown }).fr).toBe(getCachedDictionary('fr'));
		expect(await visit({ routes: {} })).toEqual({
			fr: { nav: 'Accueil', admin: 'Secret (fr)' },
			en: { gone: 'Not found' }
		});
	});

	it('ships the full dictionary when route is not in the manifest', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {} }
			})
		);
		primeDictionary('en', { a: 'A', b: 'B' });
		const handleFn = createI18nHandle({
			keyManifest: { routes: { '/known': ['a'] } }
		});
		const event = makeEvent('http://x/about', { routeId: '/about' });
		await handleFn({
			event,
			resolve: (async (evt) =>
				new Response('', { status: 200 })) as Parameters<typeof handleFn>[0]['resolve']
		});
		const { dictionaries, shared } = (event.locals as { i18n: I18nPageData }).i18n;
		expect(dictionaries).toEqual({});
		expect(shared).toEqual([{ id: expect.any(String), dictionaries: { en: { a: 'A', b: 'B' } } }]);
	});

	it('ships the full dictionary when no route id is set', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {} }
			})
		);
		primeDictionary('en', { a: 'A', b: 'B' });
		const event = makeEvent('http://x/about', { routeId: null });
		await callHandle(event);
		const { dictionaries, shared } = (event.locals as { i18n: I18nPageData }).i18n;
		expect(dictionaries).toEqual({});
		expect(shared).toEqual([{ id: expect.any(String), dictionaries: { en: { a: 'A', b: 'B' } } }]);
	});

	it('ignores Object.prototype keys in manifest.routes', async () => {
		setCurrentConfig(normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {} } }));
		primeDictionary('en', { a: 'A' });
		const handleFn = createI18nHandle({ keyManifest: { routes: { '/': ['a'] } } });
		const event = makeEvent('http://x/about', { routeId: 'toString' });
		await handleFn({
			event,
			resolve: (async () => new Response('')) as Parameters<typeof handleFn>[0]['resolve']
		});
		const { shared } = (event.locals as { i18n: I18nPageData }).i18n;
		expect(shared![0].dictionaries).toEqual({ en: { a: 'A' } });
	});

	it('invalidates the pruned cache when the fallback chain grows', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {}, 'en-GB': { parent: 'en' } }
			})
		);
		primeDictionary('en', { a: 'en-a' });
		primeDictionary('en-GB', {});
		const handleFn = createI18nHandle({ keyManifest: { routes: { '/': ['a', 'b'] } } });
		const run = async () => {
			const event = makeEvent('http://x/en-GB/', { routeId: '/' });
			await handleFn({
				event,
				resolve: (async () => new Response('')) as Parameters<typeof handleFn>[0]['resolve']
			});
			return (event.locals as { i18n: { dictionaries: Record<string, unknown> } }).i18n
				.dictionaries;
		};
		expect(await run()).toEqual({ 'en-GB': {}, en: { a: 'en-a' } });

		// Fallback chain grows from ['en-GB', 'en'] to ['en-GB', 'en', 'es']: the third source must
		// invalidate the cached entry even though the first two dictionary objects are unchanged.
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'es',
				locales: { es: {}, en: {}, 'en-GB': { parent: 'en' } }
			})
		);
		primeDictionary('es', { b: 'es-b' });
		expect(await run()).toEqual({ 'en-GB': {}, en: { a: 'en-a' }, es: { b: 'es-b' } });
	});
});

describe('the texts of the layouts', () => {
	const keyManifest = {
		routes: { '/': ['home'], '/(app)/cart': ['cart'], '/(app)/cart/pay': ['pay'], '/any': ['*'] },
		layouts: { '/': ['nav', 'gone'], '/(app)': ['menu'], '/(app)/cart': [], '/(apple)': ['no'] },
		notFound: []
	};
	const texts = (tag: string) =>
		Object.fromEntries(['home', 'cart', 'pay', 'nav', 'gone', 'menu', 'no', 'unused'].map((key) => [key, `${key} ${tag}`]));

	beforeEach(() => {
		setCurrentConfig(normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } }));
		primeDictionary('en', texts('en'));
		primeDictionary('fr', texts('fr'));
	});

	/** What the root layout sends for a route, to a browser that has the parts `held`. */
	async function visit(routeId: string | null, { url = 'http://x/fr/', held = [] as string[], handle = createI18nHandle({ keyManifest }), isData = true } = {}) {
		const event = makeEvent(url, { routeId });
		Object.assign(event, {
			route: { id: routeId },
			isDataRequest: isData,
			request: new Request(url, { headers: held.length ? { [HELD_HEADER]: held.join() } : {} })
		});
		let data!: I18nPageData;
		const response = await handle({
			event,
			resolve: (async () => {
				data = getI18nPageData(event);
				return new Response('{}', { headers: { 'content-type': 'application/json', 'cache-control': 'public' } });
			}) as never
		});
		return { ...data, shared: data.shared!, response, keys: textsOf(data).map((part) => Object.keys(part?.fr ?? {})) };
	}

	it('come apart from the page, one part per layout above it', async () => {
		expect((await visit('/')).keys).toEqual([['home'], ['nav', 'gone']]);
		expect((await visit('/(app)/cart')).keys).toEqual([['cart'], ['nav', 'gone'], ['menu']]);
		expect((await visit('/(app)/cart/pay')).keys).toEqual([['pay'], ['nav', 'gone'], ['menu']]);
		expect((await visit(null)).keys).toEqual([[], ['nav', 'gone']]);
		const all = await visit('/any');
		expect(all.dictionaries).toEqual({});
		expect(all.shared).toHaveLength(1);
		expect(all.keys[1]).toHaveLength(8);
	});

	it("are left out of a page's data when the browser says it has them", async () => {
		const { shared } = await visit('/(app)/cart');
		const [root, app] = shared.map(({ id }) => id);
		const next = await visit('/(app)/cart/pay', { held: [root, 'other', app] });
		expect(next.shared).toEqual([{ id: root }, { id: app }]);
		expect(next.dictionaries).toEqual({ fr: { pay: 'pay fr' }, en: {} });
		expect((await visit('/', { held: [app] })).shared[0].dictionaries).toBeDefined();
		// Never out of a page itself: a browser that opens it has nothing yet.
		expect((await visit('/(app)/cart', { held: [root, app], isData: false })).shared).toEqual(shared);
	});

	it('are sent again when anything in them differs: the locale, a text, a key', async () => {
		const { shared } = await visit('/');
		const held = [shared[0].id];
		expect((await visit('/', { held, url: 'http://x/' })).shared[0].dictionaries).toBeDefined();
		const changed = { routes: keyManifest.routes, layouts: { '/': ['nav'] } };
		expect((await visit('/', { held, handle: createI18nHandle({ keyManifest: changed }) })).shared[0].dictionaries).toBeDefined();
		primeDictionary('fr', { ...texts('fr'), nav: 'other' });
		expect((await visit('/', { held })).shared[0].dictionaries).toBeDefined();
		// Another server gives the same texts the same id.
		primeDictionary('fr', texts('fr'));
		expect((await visit('/', { held, handle: createI18nHandle({ keyManifest }) })).shared).toEqual([{ id: held[0] }]);
	});

	it('tell caches so, if a load lets them keep the data', async () => {
		expect((await visit('/')).response.headers.get('vary')).toBe(HELD_HEADER);
	});

	it('are found by a server load through parent(), even left out', async () => {
		const { shared } = await visit('/');
		const { response: _, keys: __, ...i18n } = await visit('/', { held: [shared[0].id] });
		const t = translator({ i18n });
		expect([t('home'), t('nav')]).toEqual(['home fr', 'nav fr']);
	});
});

describe('createI18nHandle — transformPageChunk', () => {
	it('only transforms when done=true', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		const handleFn = createI18nHandle();
		const event = makeEvent('http://x/fr/about');
		let received: { html: string; done: boolean } | undefined;
		let firstChunkResult: string | undefined;
		await handleFn({
			event,
			resolve: (async (_evt, opts) => {
				if (opts?.transformPageChunk) {
					firstChunkResult = opts.transformPageChunk({
						html: '<html><head></head><body>partial</body></html>',
						done: false
					} as Parameters<NonNullable<ResolveOptions['transformPageChunk']>>[0]) as string;
				}
				return new Response('', { status: 200 });
			}) as Parameters<typeof handleFn>[0]['resolve']
		});
		// done: false should pass html through unchanged
		expect(firstChunkResult).toBe(
			'<html><head></head><body>partial</body></html>'
		);
		expect(received).toBeUndefined();
	});
});

describe('createI18nHandle — domain mode', () => {
	function setDomainConfig(
		fallback: 'default' | '404' = 'default'
	) {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				defaultLocale: 'en',
				domainFallback: fallback,
				locales: {
					en: { domains: ['example.com'] },
					fr: { domains: ['example.fr'] }
				}
			})
		);
		primeStandardDicts();
	}

	it('matches the configured domain to a locale', async () => {
		setDomainConfig();
		const event = makeEvent('http://example.fr/about');
		await callHandle(event);
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('fr');
	});

	it("falls back to default on unmapped host with domainFallback: 'default'", async () => {
		setDomainConfig('default');
		const event = makeEvent('http://staging.example.com/about');
		await callHandle(event);
		expect((event.locals as { i18n: { locale: string } }).i18n.locale).toBe('en');
	});

	it("returns 404 on unmapped host with domainFallback: '404'", async () => {
		setDomainConfig('404');
		const event = makeEvent('http://staging.example.com/about');
		const { response, resolveCalled } = await callHandle(event);
		expect(resolveCalled).toBe(false);
		expect(response.status).toBe(404);
	});
});

describe('createI18nHandle — redirects keep the active locale (path mode)', () => {
	function setup() {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } })
		);
		primeDictionary('en', {});
		primeDictionary('fr', {});
	}
	async function run(url: string, response: Response, init: { data?: boolean; action?: boolean } = {}) {
		const event = makeEvent(url);
		(event as unknown as { isDataRequest: boolean }).isDataRequest = !!init.data;
		if (init.action) {
			(event as unknown as { request: Request }).request = new Request(url, {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' }
			});
		}
		const handle = createI18nHandle();
		return handle({ event, resolve: (async () => response) as never });
	}
	const json = (body: unknown) => {
		const text = JSON.stringify(body);
		return new Response(text, {
			headers: { 'content-type': 'application/json', 'content-length': String(text.length) }
		});
	};

	it('localizes a root-relative or same-origin Location', async () => {
		setup();
		const a = await run('http://x/fr/account', new Response(null, { status: 303, headers: { location: '/login?next=1' } }));
		expect(a.status).toBe(303);
		expect(a.headers.get('location')).toBe('/fr/login?next=1');
		const b = await run('http://x/fr/account', new Response(null, { status: 302, headers: { location: 'http://x/' } }));
		expect(b.headers.get('location')).toBe('http://x/fr');
	});

	it('leaves external, explicit-locale and default-locale redirects alone', async () => {
		setup();
		const ext = await run('http://x/fr/a', new Response(null, { status: 303, headers: { location: 'https://auth.example/login' } }));
		expect(ext.headers.get('location')).toBe('https://auth.example/login');
		const explicit = await run('http://x/fr/a', new Response(null, { status: 303, headers: { location: '/en/x' } }));
		expect(explicit.headers.get('location')).toBe('/en/x');
		const fromDefault = await run('http://x/a', new Response(null, { status: 303, headers: { location: '/login' } }));
		expect(fromDefault.headers.get('location')).toBe('/login');
	});

	it('localizes the JSON redirect of a __data.json request and an enhanced action', async () => {
		setup();
		const data = await run('http://x/fr/account', json({ type: 'redirect', location: '/login' }), { data: true });
		expect(await data.json()).toEqual({ type: 'redirect', location: '/fr/login' });
		const action = await run('http://x/fr/account', json({ type: 'redirect', status: 303, location: '/done' }), { action: true });
		expect(await action.json()).toEqual({ type: 'redirect', status: 303, location: '/fr/done' });
	});

	it('localizes an enhanced action redirect as SvelteKit builds it: no content-length', async () => {
		setup();
		const result = Response.json({ type: 'redirect', status: 303, location: '/done' });
		expect(result.headers.has('content-length')).toBe(false);
		const action = await run('http://x/fr/account', result, { action: true });
		expect(await action.json()).toEqual({ type: 'redirect', status: 303, location: '/fr/done' });
	});

	it('localizes a redirect to resolve(), which SvelteKit makes relative to the page', async () => {
		setup();
		// resolve('/login') on /fr/account, on /fr/a/b, and resolve('/')
		const page = (from: string, location: string) =>
			run(from, new Response(null, { status: 303, headers: { location } })).then((r) =>
				r.headers.get('location')
			);
		expect(await page('http://x/fr/account', '../login?next=1')).toBe('/fr/login?next=1');
		expect(await page('http://x/fr/a/b', '../../login')).toBe('/fr/login');
		expect(await page('http://x/fr/account', '../')).toBe('/fr');
		// Relative targets that stay in the locale, or name one, are already right.
		expect(await page('http://x/fr/a/b', './c')).toBe('./c');
		expect(await page('http://x/fr/a', '../en/x')).toBe('../en/x');
		expect(await page('http://x/fr/a', '?step=2')).toBe('?step=2');
		const data = await run('http://x/fr/account', json({ type: 'redirect', location: '../login' }), { data: true });
		expect((await data.json()).location).toBe('/fr/login');
		const action = await run(
			'http://x/fr/account',
			Response.json({ type: 'redirect', status: 303, location: '../login' }),
			{ action: true }
		);
		expect((await action.json()).location).toBe('/fr/login');
	});

	it('links to the other languages on localhost when the request came from there', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				locales: { en: { domains: ['example.com'] }, fr: { domains: ['example.fr'] } }
			})
		);
		const link = async (url: string) => {
			let out = '';
			await createI18nHandle()({
				event: makeEvent(url),
				resolve: (async () => ((out = localizeHref('/about', 'en')), new Response())) as never
			});
			return out;
		};
		expect(await link('http://fr.localhost:5173/')).toBe('//en.localhost:5173/about');
		expect(await link('https://example.fr/')).toBe('//example.com/about');
	});

	it('gives localizeHref() the page that resolve() made its href relative to', async () => {
		setup();
		const render = async (url: string, fn: () => string) => {
			let out = '';
			await createI18nHandle()({
				event: makeEvent(url),
				resolve: (async () => ((out = fn()), new Response(''))) as never
			});
			return out;
		};
		// resolve('/about') is '../about' on /fr/cart, './about' on /cart
		expect(await render('http://x/fr/cart', () => localizeHref('../about', 'en'))).toBe('/en/about');
		expect(await render('http://x/fr/cart', () => localizeHref('../about?x#y'))).toBe('/fr/about?x#y');
		expect(await render('http://x/cart', () => localizeHref('./about', 'fr'))).toBe('/fr/about');
		expect(localizeHref('../about', 'fr')).toBe('../about'); // no page to resolve it from
	});

	it('passes other action results through, and unsized JSON that is not an action result', async () => {
		setup();
		const success = Response.json({ type: 'success', status: 200, data: '[{"location":1},"/done"]' });
		expect(await run('http://x/fr/account', success, { action: true })).toBe(success);
		const big = Response.json({ type: 'redirect', location: '/x', pad: 'x'.repeat(5000) });
		expect(await run('http://x/fr/account', big, { action: true })).toBe(big);
		// A data request always declares its length: without one the body is left unread.
		const unsized = Response.json({ type: 'redirect', location: '/x' });
		expect(await run('http://x/fr/account', unsized, { data: true })).toBe(unsized);
	});

	it('localizes a redirect thrown by a later handle (sequence: i18n, auth guard)', async () => {
		setup();
		const { redirect } = await import('@sveltejs/kit');
		const handle = createI18nHandle();
		let thrown: unknown;
		try {
			await handle({
				event: makeEvent('http://x/fr/account'),
				resolve: (() => redirect(303, '/login')) as never
			});
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toMatchObject({ status: 303, location: '/fr/login' });
		// Other errors pass through untouched.
		const boom = new Error('boom');
		await expect(
			Promise.resolve(
				handle({ event: makeEvent('http://x/fr/account'), resolve: (() => { throw boom; }) as never })
			)
		).rejects.toBe(boom);
	});

	it('passes ordinary data payloads through untouched', async () => {
		setup();
		const payload = json({ type: 'data', nodes: [] });
		const res = await run('http://x/fr/account', payload, { data: true });
		expect(res).toBe(payload);
	});
});

describe('getI18nPageData', () => {
	const tracked = () => {
		const url = new URL('http://x/fr/cart?q=1');
		const reads: string[] = [];
		const pathname = url.pathname;
		Object.defineProperty(url, 'pathname', { get: () => (reads.push('pathname'), pathname) });
		return { url, reads };
	};
	const locals = { i18n: { locale: 'fr', rtl: false, dictionaries: { fr: {} } } } as never;

	it('returns the locals data with SEO links, reading url so the load re-runs', () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } })
		);
		const { url, reads } = tracked();
		const data = getI18nPageData({ locals, url });
		expect(data.locale).toBe('fr');
		expect(data.dictionaries).toEqual({ fr: {} });
		expect(data.seo?.canonical).toBe('http://x/fr/cart');
		expect(reads.length).toBeGreaterThan(0);
	});

	it('still reads url with seo: false', () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', seo: false, locales: { en: {}, fr: {} } })
		);
		const { url, reads } = tracked();
		expect(getI18nPageData({ locals, url }).seo).toBeUndefined();
		expect(reads.length).toBeGreaterThan(0);
	});

	/** What SvelteKit sees the load read, and so what makes it run again. */
	function readsOf(routeId: string | null, config: Partial<Parameters<typeof normalizeConfig>[0]>) {
		setCurrentConfig(normalizeConfig({ defaultLocale: 'en', locales: { en: {}, fr: {} }, ...config }));
		const url = new URL('http://x/fr/cart?q=1');
		const reads: string[] = [];
		let tracking = true;
		const read = (name: string) => tracking && reads.push(name);
		const { searchParams, pathname, href } = url;
		Object.defineProperty(url, 'pathname', { get: () => (read('pathname'), pathname) });
		Object.defineProperty(url, 'href', { get: () => (read('href'), href) });
		Object.defineProperty(url, 'toString', { value: () => (read('href'), href) });
		Object.defineProperty(url, 'searchParams', {
			value: { get: (name: string) => (read(`?${name}`), searchParams.get(name)) }
		});
		const data = getI18nPageData({
			locals,
			url,
			route: { get id() { return read('route'), routeId; } } as never,
			params: new Proxy({}, { get: (_, name) => void read(`[${String(name)}]`) }),
			untrack: (run) => {
				tracking = false;
				try {
					return run();
				} finally {
					tracking = true;
				}
			}
		});
		return { reads, data };
	}

	it('reads only what the page data depends on: the route, its params, and the query parameters that count', () => {
		const route = '/[[shop]]/(app)/[...path]/[id=int]-[size]';
		const { reads, data } = readsOf(route, { mode: 'cookie', seo: { keepParams: ['page'] } });
		expect(reads).toEqual(['route', '?lang', '[shop]', '[path]', '[id]', '[size]', '?page']);
		expect(data.seo?.canonical).toBe('http://x/fr/cart?lang=fr');
		expect(readsOf(route, { mode: 'cookie', seo: false }).reads).toEqual(['route', '?lang']);
		expect(readsOf(null, { mode: 'domain', seo: false }).reads).toEqual(['route']);
	});

	it('reads the whole url in path mode, where only the path has the locale', () => {
		expect(readsOf('/about', { mode: 'path' }).reads).toContain('pathname');
	});

	it('throws a setup error without the handle', () => {
		expect(() => getI18nPageData({ locals: {} as never, url: new URL('http://x/') })).toThrow(
			/createI18nHandle/
		);
	});
});

describe('withLocale()', () => {
	const load = (hello: string) => vi.fn(async () => ({ default: { hello } }));
	beforeEach(() => {
		clearDictionaryCache();
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: { load: load('Hello') }, fr: { load: load('Bonjour') } } })
		);
	});

	it("runs code in another locale than the visitor's, then gives theirs back", async () => {
		const seen: unknown[] = [];
		await createI18nHandle()({
			event: makeEvent('http://x/about'),
			resolve: (async () => {
				const read = () => [t('hello'), getCurrentLocale().code, localizeHref('/cart')];
				seen.push(read());
				const mail = withLocale('fr', async () => {
					await new Promise((resolve) => setTimeout(resolve, 5));
					return read();
				});
				seen.push(read(), await mail, read());
				return new Response('');
			}) as never
		});
		const [en, fr] = [['Hello', 'en', '/cart'], ['Bonjour', 'fr', '/fr/cart']];
		expect(seen).toEqual([en, en, fr, en]);
	});

	it('works outside a request, and gives the default locale for one the app lacks', async () => {
		expect(await withLocale('fr', () => t('hello'))).toBe('Bonjour');
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await withLocale('de', () => t('hello'))).toBe('Hello');
		expect(warned.mock.calls[0][0]).toContain('unknown-locale');
		warned.mockRestore();
		await expect(withLocale('fr', () => { throw new Error('mail'); })).rejects.toThrow('mail');
	});
});
