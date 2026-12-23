import type { Cookies, RequestEvent } from '@sveltejs/kit';
import type { ResolveOptions } from '@sveltejs/kit/hooks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	refreshAll: vi.fn(async () => {})
}));

import { setClientLocaleAccessor } from '../../src/lib/active-locale.ts';
import { localizedNavigationTarget } from '../../src/lib/client-links.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearDictionaryCache, primeDictionary } from '../../src/lib/dictionary.ts';
import { createI18nHandle } from '../../src/lib/hooks.ts';
import { localizeHref, setLocale } from '../../src/lib/locale.ts';
import {
	extractPathLocale,
	hasTrailingSlash,
	localizeLink,
	localizePath
} from '../../src/lib/path-locale.ts';
import { createI18nReroute } from '../../src/lib/reroute.ts';
import { getSeoLinks } from '../../src/lib/seo.ts';
import { rewriteLinks } from '../../src/lib/ssr-rewrite.ts';
import type { ResolvedI18nConfig } from '../../src/lib/types.ts';

// SvelteKit's `paths.base`: the app lives under `/app`, and the locale goes after it.
const locales = { en: {}, fr: {}, es: {} };
const config: ResolvedI18nConfig = {
	...normalizeConfig({ mode: 'path', defaultLocale: 'en', locales }),
	base: '/app'
};
const noBase = normalizeConfig({ mode: 'path', defaultLocale: 'en', locales });

beforeEach(() => {
	vi.restoreAllMocks();
	clearDictionaryCache();
	setCurrentConfig(config);
});

describe('path helpers under a base', () => {
	it('find the locale after the base, and none outside it', () => {
		expect(extractPathLocale('/app/fr/about', config)).toEqual({ code: 'fr', rest: '/app/about' });
		expect(extractPathLocale('/app/fr', config)).toEqual({ code: 'fr', rest: '/app/' });
		expect(extractPathLocale('/app/fr/', config)).toEqual({ code: 'fr', rest: '/app/' });
		expect(extractPathLocale('/app/about', config)).toEqual({ code: undefined, rest: '/app/about' });
		expect(extractPathLocale('/app', config)).toEqual({ code: undefined, rest: '/app' });
		expect(extractPathLocale('/fr/about', config).code).toBeUndefined();
		expect(extractPathLocale('/apple/fr', config).code).toBeUndefined();
	});

	it('put the prefix after the base and leave other paths alone', () => {
		expect(localizePath('/app/about', 'fr', config)).toBe('/app/fr/about');
		expect(localizePath('/app/', 'fr', config)).toBe('/app/fr');
		expect(localizePath('/app', 'fr', config)).toBe('/app/fr');
		expect(localizePath('/app/', 'fr', config, true)).toBe('/app/fr/');
		expect(localizePath('/app/about', 'en', config)).toBe('/app/about');
		expect(localizePath('/app/', 'en', config)).toBe('/app/');
		expect(localizePath('/about', 'fr', config)).toBe('/about');
		expect(localizePath('/apple', 'fr', config)).toBe('/apple');
	});

	it("don't count the slash SvelteKit always gives the base root as a trailing slash", () => {
		expect(hasTrailingSlash('/app/', config)).toBe(false);
		expect(hasTrailingSlash('/app/fr/', config)).toBe(true);
		expect(hasTrailingSlash('/app/fr', config)).toBe(false);
		expect(hasTrailingSlash('/', noBase)).toBe(false);
		expect(hasTrailingSlash('/fr/', noBase)).toBe(true);
	});

	it('a link to the base root keeps following locale switches', () => {
		const first = localizeLink('/app', null, 'fr', config)!;
		expect(first).toEqual({ value: '/app/fr', original: '/app' });
		expect(localizeLink(first.value, first.original, 'es', config, first.value)).toEqual({
			value: '/app/es',
			original: '/app'
		});
		expect(localizeLink('/app/fr?q', '/app?q', 'en', config, '/app/fr?q')).toEqual({ value: '/app?q', original: null });
	});

	it('localize links inside the base only', () => {
		expect(localizeLink('/app/about?x#y', null, 'fr', config)).toEqual({
			value: '/app/fr/about?x#y',
			original: '/app/about?x#y'
		});
		expect(localizeLink('/app/es/about', null, 'fr', config)).toEqual({
			value: '/app/es/about',
			original: null
		});
		expect(localizeLink('/app/fr/about', '/app/about', 'es', config, '/app/fr/about')).toEqual({
			value: '/app/es/about',
			original: '/app/about'
		});
		expect(localizeLink('/app/fr/about', '/app/about', 'en', config, '/app/fr/about')).toEqual({
			value: '/app/about',
			original: null
		});
		expect(localizeLink('/about', null, 'fr', config)).toBeUndefined();
		expect(localizeLink('/apple', null, 'fr', config)).toBeUndefined();
	});
});

describe('reroute under a base', () => {
	const reroute = (url: string) => {
		const fn = createI18nReroute();
		return fn({ url: new URL(url) } as Parameters<typeof fn>[0]) ?? undefined;
	};

	it('returns the locale-free path with the base, as SvelteKit expects', () => {
		expect(reroute('http://x/app/fr/about')).toBe('/app/about');
		expect(reroute('http://x/app/fr')).toBe('/app/');
		expect(reroute('http://x/app/about')).toBeUndefined();
		expect(reroute('http://x/fr/about')).toBeUndefined();
	});
});

function makeEvent(url: string, method = 'GET'): RequestEvent {
	return {
		url: new URL(url),
		cookies: { get: () => undefined, set: () => {} } as unknown as Cookies,
		request: new Request(url, { method }),
		locals: {},
		route: { id: '/' }
	} as unknown as RequestEvent;
}

async function handle(url: string, render: string | Response, method = 'GET') {
	primeDictionary('en', {});
	primeDictionary('fr', {});
	primeDictionary('es', {});
	let html: string | undefined;
	const response = await createI18nHandle()({
		event: makeEvent(url, method),
		resolve: (async (_event: RequestEvent, opts?: ResolveOptions) => {
			if (render instanceof Response) return render;
			html = opts?.transformPageChunk?.({ html: render, done: true }) as string;
			return new Response(html, { headers: { 'content-type': 'text/html' } });
		}) as never
	});
	return { response, html };
}

describe('handle under a base', () => {
	it("redirects the default locale's prefixed URLs to the unprefixed ones", async () => {
		const about = await handle('http://x/app/en/about?q=1', '');
		expect(about.response.status).toBe(301);
		expect(about.response.headers.get('location')).toBe('/app/about?q=1');
		const root = await handle('http://x/app/en', '');
		expect(root.response.headers.get('location')).toBe('/app/');
		const post = await handle('http://x/app/en/login', '', 'POST');
		expect(post.response.status).toBe(308);
	});

	it('localizes links in the base, absolute or as resolve() renders them', async () => {
		// On /app/fr/cart, SvelteKit renders resolve('/about') as `../about`: /app/about.
		const { html } = await handle(
			'http://x/app/fr/cart',
			[
				'<a href="/app/about">a</a>',
				'<a href="../about">b</a>',
				'<a href="./">c</a>',
				'<a href="/other">d</a>',
				'<form action="/app/login"></form>'
			].join('')
		);
		expect(html).toBe(
			[
				'<a href="/app/fr/about" data-i18n-href="/app/about">a</a>',
				'<a href="/app/fr/about" data-i18n-href="/app/about">b</a>',
				'<a href="./">c</a>',
				'<a href="/other">d</a>',
				'<form action="/app/fr/login" data-i18n-action="/app/login"></form>'
			].join('')
		);
	});

	it('keeps the locale across redirects inside the base only', async () => {
		const redirect = (location: string) =>
			new Response(null, { status: 303, headers: { location } });
		const inBase = await handle('http://x/app/fr/account', redirect('/app/login'));
		expect(inBase.response.headers.get('location')).toBe('/app/fr/login');
		const absolute = await handle('http://x/app/fr/account', redirect('http://x/app/'));
		expect(absolute.response.headers.get('location')).toBe('http://x/app/fr');
		const outside = await handle('http://x/app/fr/account', redirect('/login'));
		expect(outside.response.headers.get('location')).toBe('/login');
		const outsideAbsolute = await handle('http://x/app/fr/account', redirect('http://x/login'));
		expect(outsideAbsolute.response.headers.get('location')).toBe('http://x/login');
	});
});

describe('the rest of path mode under a base', () => {
	it('SEO links keep the base', () => {
		const about = getSeoLinks({ url: 'http://x/app/fr/about?utm=1', locale: 'fr' })!;
		expect(about.canonical).toBe('http://x/app/fr/about');
		expect(about.xDefault).toBe('http://x/app/about');
		expect(about.alternates).toContainEqual({ hreflang: 'es', href: 'http://x/app/es/about' });
		// The default locale's root is `/app/`, but the other roots have no trailing slash.
		const root = getSeoLinks({ url: 'http://x/app/', locale: 'en' })!;
		expect(root.canonical).toBe('http://x/app/');
		expect(root.alternates).toContainEqual({ hreflang: 'fr', href: 'http://x/app/fr' });
	});

	it('localizeHref takes paths with the base, like goto', () => {
		setClientLocaleAccessor(() => 'fr');
		expect(localizeHref('/app/about?x#y')).toBe('/app/fr/about?x#y');
		expect(localizeHref('/app/fr/about', 'es')).toBe('/app/es/about');
		expect(localizeHref('/app/fr', 'en')).toBe('/app/en'); // redirects to `/app/`
		expect(localizeHref('/about')).toBe('/about');
	});

	it('localizeHref leaves paths outside the base alone in cookie and domain modes too', () => {
		setClientLocaleAccessor(() => 'en');
		setCurrentConfig({
			...normalizeConfig({
				mode: 'cookie',
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			}),
			base: '/app'
		});
		expect(localizeHref('/app/about', 'fr')).toBe('/app/about?lang=fr');
		expect(localizeHref('/other/about', 'fr')).toBe('/other/about');

		setCurrentConfig({
			...normalizeConfig({
				mode: 'domain',
				defaultLocale: 'en',
				locales: { en: { domains: ['example.com'] }, fr: { domains: ['example.fr'] } }
			}),
			base: '/app'
		});
		expect(localizeHref('/app/about', 'fr')).toBe('//example.fr/app/about');
		expect(localizeHref('/other/about', 'fr')).toBe('/other/about');
	});

	it('the navigation fallback re-prefixes inside the base only', () => {
		const nav = (path: string) =>
			({ type: 'goto', to: { url: new URL(`http://x${path}`) } }) as Parameters<
				typeof localizedNavigationTarget
			>[0];
		expect(localizedNavigationTarget(nav('/app/cart?q'), 'fr', config)).toBe('/app/fr/cart?q');
		expect(localizedNavigationTarget(nav('/app'), 'fr', config)).toBe('/app/fr');
		expect(localizedNavigationTarget(nav('/other'), 'fr', config)).toBeUndefined();
	});

	it('setLocale switches the segment after the base', async () => {
		const { goto } = await import('$app/navigation');
		const location = { pathname: '/app/', search: '?q=1', hash: '' };
		vi.stubGlobal('window', { location });
		try {
			await setLocale('fr');
			expect(goto).toHaveBeenLastCalledWith('/app/fr?q=1', { refreshAll: true, reset: false });
			location.pathname = '/app/fr/cart';
			await setLocale('en');
			expect(goto).toHaveBeenLastCalledWith('/app/cart?q=1', { refreshAll: true, reset: false });
			location.pathname = '/app/fr';
			await setLocale('en');
			expect(goto).toHaveBeenLastCalledWith('/app/?q=1', { refreshAll: true, reset: false });
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('relative links from resolve() (no base)', () => {
	const page = (body: string, path: string) => rewriteLinks(body, 'fr', noBase, path);

	it('are localized when they leave the locale, and kept when they stay in it', () => {
		// resolve('/about') renders as `../about` on /fr/cart: /about, the English page.
		expect(page('<a href="../about">x</a>', '/fr/cart')).toBe(
			'<a href="/fr/about" data-i18n-href="/about">x</a>'
		);
		expect(page('<a href="../../">x</a>', '/fr/blog/post')).toBe(
			'<a href="/fr" data-i18n-href="/">x</a>'
		);
		expect(page('<a href="./about">x</a>', '/fr/cart')).toBe('<a href="./about">x</a>');
		expect(page('<a href="..">x</a>', '/fr/blog/post')).toBe('<a href="..">x</a>');
		expect(page('<a href=".hidden">x</a>', '/fr/cart')).toBe('<a href=".hidden">x</a>');
	});

	it('resolve as the browser would', () => {
		const pages = ['/', '/fr', '/fr/', '/fr/shop', '/fr/shop/', '/fr/a/b/c', '/x/y'];
		const values = [
			'.', '..', './', '../', '../..', '../../', './a', '../a', '../../a', '../../../../a',
			'./a?x=1#h', './?q', '../a/b/', './a/../b', './a/./b', './.hidden', './.well-known/x'
		];
		for (const path of pages) {
			for (const value of values) {
				const url = new URL(value, `http://h${path}`);
				const resolved = url.pathname + url.search + url.hash;
				const next = localizeLink(resolved, null, 'fr', noBase)!;
				const expected =
					next.original === null
						? `<a href="${value}">x</a>`
						: `<a href="${next.value}" data-i18n-href="${resolved}">x</a>`;
				expect(page(`<a href="${value}">x</a>`, path), `${value} on ${path}`).toBe(expected);
			}
		}
	});

	it('are left alone without the page path, or when they are files or explicit', () => {
		expect(rewriteLinks('<a href="../about">x</a>', 'fr', noBase)).toBe('<a href="../about">x</a>');
		expect(page('<a href="../brochure.pdf" download>x</a>', '/fr/cart')).toBe(
			'<a href="../brochure.pdf" download>x</a>'
		);
		expect(page('<a href="../es/cart">x</a>', '/fr/cart')).toBe('<a href="../es/cart">x</a>');
	});
});
