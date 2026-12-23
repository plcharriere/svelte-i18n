import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const navigation = vi.hoisted(() => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	refreshAll: vi.fn(async () => {})
}));
vi.mock('$app/navigation', () => navigation);

import { createI18n } from '../../src/lib/create.ts';
import { goto } from '../../src/lib/navigation.ts';
import { navigating, page } from '../stubs/app-state.svelte.ts';
import Links from '../fixtures/Links.svelte';

const pageData = (locale: string) => ({
	i18n: { locale, rtl: false, dictionaries: { [locale]: {} } }
});

// Effects flush synchronously; MutationObserver callbacks run on a later microtask.
async function settle() {
	flushSync();
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
}

const attr = (id: string, name = 'href') => document.getElementById(id)?.getAttribute(name);

let app: ReturnType<typeof mount> & {
	reveal: () => void;
	setHref: (value: string) => void;
};

beforeEach(async () => {
	createI18n({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } });
	page.data = pageData('fr');
	document.body.innerHTML = '';
	app = mount(Links, { target: document.body }) as typeof app;
	await settle();
});

afterEach(() => {
	unmount(app);
	navigation.goto.mockClear();
});

describe('<I18n /> in path mode', () => {
	it('sets the document language and localizes the links on mount', () => {
		expect(document.documentElement.lang).toBe('fr');
		expect(document.documentElement.dir).toBe('ltr');
		expect(attr('static')).toBe('/fr/cart');
		expect(attr('static', 'data-i18n-href')).toBe('/cart');
		expect(attr('form', 'action')).toBe('/fr/search');
		expect(attr('button', 'formaction')).toBe('/fr/search?/save');
		expect(attr('submit', 'formaction')).toBe('/fr/search?/draft');
		expect(attr('switcher')).toBe('/es/cart');
		expect(attr('file')).toBe('/brochure.pdf');
	});

	it('localizes links rendered later, including SVG links', async () => {
		app.reveal();
		await settle();
		expect(attr('late')).toBe('/fr/late?x=1#h');
		expect(attr('svg')).toBe('/fr/svg');
	});

	it('re-localizes an href Svelte updates', async () => {
		app.setHref('/contact');
		await settle();
		expect(attr('dynamic')).toBe('/fr/contact');
		expect(attr('dynamic', 'data-i18n-href')).toBe('/contact');
	});

	it('restores and re-localizes an anchor when download or rel="external" toggles in the DOM', async () => {
		const el = document.getElementById('static')!;
		expect(el.getAttribute('href')).toBe('/fr/cart');
		el.setAttribute('download', '');
		await settle();
		expect(el.getAttribute('href')).toBe('/cart');
		expect(el.getAttribute('data-i18n-href')).toBeNull();
		el.removeAttribute('download');
		await settle();
		expect(el.getAttribute('href')).toBe('/fr/cart');
	});

	it('follows locale switches, leaving explicit locale links alone', async () => {
		app.reveal();
		page.data = pageData('es');
		await settle();
		expect(document.documentElement.lang).toBe('es');
		expect(attr('static')).toBe('/es/cart');
		expect(attr('late')).toBe('/es/late?x=1#h');
		expect(attr('switcher')).toBe('/es/cart');

		page.data = pageData('en');
		await settle();
		expect(attr('static')).toBe('/cart');
		expect(attr('static', 'data-i18n-href')).toBeNull();
		expect(attr('form', 'action')).toBe('/search');
	});

	it('re-issues an unprefixed goto() in the active locale', () => {
		const onNavigate = navigation.beforeNavigate.mock.calls.at(-1)![0] as (nav: unknown) => void;
		const cancel = vi.fn();
		onNavigate({ type: 'goto', to: { url: new URL('http://localhost/cart?q=1') }, willUnload: false, cancel });
		expect(cancel).toHaveBeenCalled();
		expect(navigation.goto).toHaveBeenCalledWith('/fr/cart?q=1');

		// Already localized (a clicked link, or goto(localizeHref(...))): untouched.
		const pass = vi.fn();
		onNavigate({ type: 'link', to: { url: new URL('http://localhost/fr/cart') }, willUnload: false, cancel: pass });
		expect(pass).not.toHaveBeenCalled();
	});

	it('localizes links again after a stay on the default locale, which needs no watching', async () => {
		page.data = pageData('en');
		await settle();
		app.reveal();
		app.setHref('/contact');
		await settle();
		expect([attr('late'), attr('dynamic')]).toEqual(['/late?x=1#h', '/contact']);
		page.data = pageData('es');
		await settle();
		expect([attr('late'), attr('dynamic')]).toEqual(['/es/late?x=1#h', '/es/contact']);
		app.setHref('/about');
		await settle();
		expect(attr('dynamic')).toBe('/es/about');
	});

	it('repairs a link that was out of the document during a switch to the default locale', async () => {
		const link = document.getElementById('static')!;
		expect(attr('static')).toBe('/fr/cart');
		const parent = link.parentNode!;
		const next = link.nextSibling;
		link.remove();
		page.data = pageData('en');
		await settle();
		parent.insertBefore(link, next);
		await settle();
		expect(attr('static')).toBe('/cart');
	});

	it("goto() localizes the URL itself and keeps SvelteKit's options", async () => {
		const options = { replace: true, reset: false, state: { a: 1 } };
		const to = async (url: string | URL) => {
			navigation.goto.mockClear();
			await goto(url, options as never);
			return navigation.goto.mock.calls[0] as unknown[];
		};
		history.replaceState(null, '', '/fr/list');
		expect(await to('/cart?q=1#h')).toEqual(['/fr/cart?q=1#h', options]);
		expect(await to(new URL('http://localhost/cart'))).toEqual(['/fr/cart', options]);
		for (const url of ['/es/cart', '?q=2', 'https://other.test/x', '/fr/cart']) {
			expect((await to(url))[0], url).toBe(url);
		}
		expect((await to('../cart'))[0]).toBe('/fr/cart'); // `/cart`, from `/fr/list`
		page.data = pageData('en');
		await settle();
		expect((await to('/cart'))[0]).toBe('/cart');
		history.replaceState(null, '', '/');
	});

	it("keeps a button's formaction in the locale when it changes, and across switches", async () => {
		document.getElementById('button')!.setAttribute('formaction', '/search?/other');
		await settle();
		expect(attr('button', 'formaction')).toBe('/fr/search?/other');
		page.data = pageData('es');
		await settle();
		expect(attr('button', 'formaction')).toBe('/es/search?/other');
		page.data = pageData('en');
		await settle();
		expect(attr('button', 'formaction')).toBe('/search?/other');
		expect(attr('button', 'data-i18n-formaction')).toBeNull();
	});

	it('stops localizing once unmounted', async () => {
		unmount(app);
		const a = document.createElement('a');
		a.setAttribute('href', '/after');
		document.body.append(a);
		await settle();
		expect(a.getAttribute('href')).toBe('/after');
		app = mount(Links, { target: document.body }) as typeof app; // for afterEach
	});
});

describe('<I18n /> in cookie mode', () => {
	it('saves the locale of a followed link, unless the page loads from the server', async () => {
		createI18n({ mode: 'cookie', defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } });
		const written = vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {});
		const follow = async (url: string, id: string | null = '/about') => {
			written.mockClear();
			navigating.to = { url: new URL(url, 'http://localhost'), route: { id } };
			await settle();
			navigating.to = null;
			await settle();
			return written.mock.calls.map(([cookie]) => cookie.split(';')[0]);
		};
		expect(await follow('/about?lang=es')).toEqual(['locale=es']);
		expect(await follow('/about')).toEqual([]);
		expect(await follow('/about?lang=xx')).toEqual([]);
		expect(await follow('/nowhere?lang=es', null)).toEqual([]);
		createI18n({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } });
		expect(await follow('/about?lang=es')).toEqual([]);
		written.mockRestore();
	});
});
