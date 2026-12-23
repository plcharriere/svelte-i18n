import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const navigation = vi.hoisted(() => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	refreshAll: vi.fn(async () => {})
}));
vi.mock('$app/navigation', () => navigation);

import { createI18n } from '../../src/lib/create.ts';
import { page } from '../stubs/app-state.svelte.ts';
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
