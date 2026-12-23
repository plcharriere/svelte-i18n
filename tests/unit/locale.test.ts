import { beforeEach, describe, expect, it, vi } from 'vitest';

// SvelteKit's navigation, mocked so tests can watch and delay goto().
vi.mock('$app/navigation', () => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	refreshAll: vi.fn(async () => {})
}));

import { setClientLocaleAccessor, setServerLocaleAccessor } from '../../src/lib/active-locale.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { isLoadingLocale, setLoadingLocale } from '../../src/lib/loading.svelte.ts';
import {
	getCurrentLocale,
	getDefaultLocale,
	getLocales,
	localizeHref,
	setLocale
} from '../../src/lib/locale.ts';
import { page } from '../stubs/app-state.svelte.ts';

// Focus: the two warning branches of setLocale() that are reachable without a
// browser environment — both short-circuit with `return` before touching
// `$app/navigation` or `window.location`, so we don't need to mock the world.

beforeEach(() => {
	vi.restoreAllMocks();
});

describe('setLocale()', () => {
	it('is a no-op when called with an unknown locale code', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { goto } = await import('$app/navigation');
		await setLocale('de');
		expect(goto).not.toHaveBeenCalled();
	});

	it('is a no-op in domain mode when the locale has no configured domains', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				defaultLocale: 'en',
				locales: {
					en: { domains: ['example.com'] },
					fr: {}
				}
			})
		);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { goto } = await import('$app/navigation');
		await setLocale('fr');
		expect(goto).not.toHaveBeenCalled();
	});
});

describe('getCurrentLocale / getDefaultLocale / getLocales', () => {
	beforeEach(() => {
		setClientLocaleAccessor(() => undefined);
		setServerLocaleAccessor(() => undefined);
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: {
					en: { label: 'English', nativeLabel: 'English' },
					fr: { label: 'French', nativeLabel: 'Français' },
					ar: { label: 'Arabic', nativeLabel: 'العربية', rtl: true }
				}
			})
		);
	});

	it('is a no-op in domain mode for a variant whose domains are inherited from its parent', async () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				defaultLocale: 'en',
				locales: {
					en: { domains: ['example.com'] },
					'en-GB': { parent: 'en' }
				}
			})
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await setLocale('en-GB');
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('no-domain-mapping'));
	});

	it('getCurrentLocale falls back to default when no accessor is set', () => {
		expect(getCurrentLocale().code).toBe('en');
	});

	it('getCurrentLocale returns the active accessor value', () => {
		setServerLocaleAccessor(() => 'fr');
		expect(getCurrentLocale()).toEqual({
			code: 'fr',
			label: 'French',
			nativeLabel: 'Français',
			rtl: false
		});
	});

	it('getCurrentLocale falls back to default when accessor returns an unknown code', () => {
		setServerLocaleAccessor(() => 'xx');
		expect(getCurrentLocale().code).toBe('en');
	});

	it('getDefaultLocale returns the configured default locale metadata', () => {
		setServerLocaleAccessor(() => 'fr');
		expect(getDefaultLocale()).toEqual({
			code: 'en',
			label: 'English',
			nativeLabel: 'English',
			rtl: false
		});
	});

	it('getLocales returns all configured locales with metadata', () => {
		const locales = getLocales();
		expect(locales).toHaveLength(3);
		expect(locales.find((l) => l.code === 'ar')).toEqual({
			code: 'ar',
			label: 'Arabic',
			nativeLabel: 'العربية',
			rtl: true
		});
	});

	it('getLocales preserves declaration order via config.codes', () => {
		expect(getLocales().map((l) => l.code)).toEqual(['en', 'fr', 'ar']);
	});
});

describe('setLocale() — overlapping path-mode switches', () => {
	it("a slower, earlier switch does not end a later one's loading state", async () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } })
		);
		const nav = await import('$app/navigation');
		const { getLoadingLocale, isLoadingLocale } = await import('../../src/lib/loading.svelte.ts');
		vi.stubGlobal('window', { location: { pathname: '/about', search: '?q=1', hash: '' } });
		const release: Array<() => void> = [];
		vi.mocked(nav.goto).mockClear();
		vi.mocked(nav.goto).mockImplementation(() => new Promise<void>((r) => release.push(r)));

		const first = setLocale('fr');
		const second = setLocale('es');
		expect(vi.mocked(nav.goto).mock.calls.map(([target]) => target)).toEqual([
			'/fr/about?q=1',
			'/es/about?q=1'
		]);
		expect(getLoadingLocale()).toBe('es');

		// The first navigation settles (superseded): the switch to `es` is still loading.
		release[0]();
		await first;
		expect(getLoadingLocale()).toBe('es');

		release[1]();
		await second;
		expect(isLoadingLocale()).toBe(false);
		vi.mocked(nav.goto).mockImplementation(async () => {});
		vi.unstubAllGlobals();
	});
});

describe('setLocale() — scroll position and focus', () => {
	it('are kept: goto() would reset both by default', async () => {
		const nav = await import('$app/navigation');
		for (const [mode, href] of [
			['path', 'http://x/fr/about'],
			['cookie', 'http://x/about?lang=fr']
		] as const) {
			setCurrentConfig(normalizeConfig({ mode, defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } }));
			const { pathname, search, hash } = new URL(href);
			vi.stubGlobal('window', { location: { href, pathname, search, hash } });
			vi.stubGlobal('document', {});
			vi.mocked(nav.goto).mockClear();
			await setLocale('es');
			expect(vi.mocked(nav.goto).mock.calls[0][1]).toMatchObject({ refreshAll: true, reset: false });
			vi.unstubAllGlobals();
		}
	});
});

describe('setLocale() — on the 404 page of a URL no route matches', () => {
	// SvelteKit's goto() throws there, and its refreshAll() does nothing.
	async function switchTo(code: string, mode: 'path' | 'cookie', href: string) {
		const nav = await import('$app/navigation');
		vi.mocked(nav.goto).mockClear();
		vi.mocked(nav.refreshAll).mockClear();
		setCurrentConfig(normalizeConfig({ mode, defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } }));
		setClientLocaleAccessor(() => 'fr');
		const { pathname, search, hash, protocol } = new URL(href);
		const location = { href, pathname, search, hash, protocol, replace: vi.fn(), reload: vi.fn() };
		vi.stubGlobal('window', { location, addEventListener: vi.fn() });
		vi.stubGlobal('document', { cookie: '' });
		page.route.id = null;
		await Promise.race([setLocale(code), new Promise((resolve) => setTimeout(resolve))]);
		const loading = isLoadingLocale();
		expect(nav.goto).not.toHaveBeenCalled();
		expect(nav.refreshAll).not.toHaveBeenCalled();
		page.route.id = '/';
		setClientLocaleAccessor(() => undefined);
		setLoadingLocale(undefined);
		vi.unstubAllGlobals();
		return { location, loading };
	}

	it('path mode: loads the page of the other locale', async () => {
		const { location, loading } = await switchTo('es', 'path', 'http://x/fr/nowhere?a=1#b');
		expect(location.href).toBe('/es/nowhere?a=1#b');
		expect(loading).toBe(true);
		const same = await switchTo('fr', 'path', 'http://x/fr/nowhere#b');
		expect(same.location.href).toBe('http://x/fr/nowhere#b');
		expect(same.loading).toBe(false);
	});

	it('cookie mode: loads the page again, without a ?lang=', async () => {
		const { location, loading } = await switchTo('es', 'cookie', 'http://x/nowhere?a=1');
		expect(location.reload).toHaveBeenCalledOnce();
		expect(location.replace).not.toHaveBeenCalled();
		expect(loading).toBe(true);
		const named = await switchTo('es', 'cookie', 'http://x/nowhere?lang=fr&a=1#b');
		expect(named.location.replace).toHaveBeenCalledWith('http://x/nowhere?a=1#b');
		expect(named.location.reload).not.toHaveBeenCalled();
	});
});

describe('setLocale() — the cookie', () => {
	it("keeps the Secure flag SvelteKit gives the server's cookie on https, and only there", async () => {
		setCurrentConfig(normalizeConfig({ mode: 'cookie', defaultLocale: 'en', locales: { en: {}, fr: {} } }));
		for (const [href, secure] of [['https://x.test/a', true], ['http://localhost/a', false]] as const) {
			const doc = { cookie: '' };
			const { protocol } = new URL(href);
			vi.stubGlobal('window', { location: { href, protocol } });
			vi.stubGlobal('document', doc);
			await setLocale('fr');
			expect(doc.cookie).toMatch(/^locale=fr; path=\/; max-age=31536000; SameSite=lax/);
			expect(doc.cookie.endsWith('; Secure'), href).toBe(secure);
			vi.unstubAllGlobals();
		}
	});

	it('takes its attributes from cookieOptions', async () => {
		const cookieOptions = { path: '/app', domain: 'example.com', sameSite: 'none', maxAge: 60 } as const;
		setCurrentConfig(normalizeConfig({ mode: 'cookie', cookieOptions, locales: { en: {}, fr: {} } }));
		const doc = { cookie: '' };
		vi.stubGlobal('window', { location: { href: 'https://example.com/app', protocol: 'https:' } });
		vi.stubGlobal('document', doc);
		await setLocale('fr');
		expect(doc.cookie).toBe('locale=fr; path=/app; max-age=60; SameSite=none; domain=example.com; Secure');
		vi.unstubAllGlobals();
	});
});

describe('setLocale() — domain mode', () => {
	function setup(host: string) {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				defaultLocale: 'en',
				locales: {
					en: { domains: ['example.com', 'en.example.com'] },
					fr: { domains: ['example.fr'] }
				}
			})
		);
		const listeners: Record<string, (event: { persisted: boolean }) => void> = {};
		const location = { host, href: `https://${host}/about?x=1` };
		vi.stubGlobal('window', {
			location,
			addEventListener: (type: string, fn: (event: { persisted: boolean }) => void) => {
				listeners[type] = fn;
			}
		});
		return { location, listeners };
	}

	it("navigates to the locale's domain, and stops loading if the page comes back from the bfcache", async () => {
		const { isLoadingLocale } = await import('../../src/lib/loading.svelte.ts');
		const { location, listeners } = setup('example.com');
		await setLocale('fr');
		expect(location.href).toBe('https://example.fr/about?x=1');
		expect(isLoadingLocale('fr')).toBe(true);
		listeners.pageshow({ persisted: true });
		expect(isLoadingLocale()).toBe(false);
		vi.unstubAllGlobals();
	});

	it("goes to the domain's own port, not the current one", async () => {
		const { setLoadingLocale } = await import('../../src/lib/loading.svelte.ts');
		const { location } = setup('example.com:8443');
		await setLocale('fr');
		expect(location.href).toBe('https://example.fr/about?x=1');
		setLoadingLocale(undefined);
		vi.unstubAllGlobals();
	});

	it('stays on localhost, on the same port', async () => {
		const { setLoadingLocale } = await import('../../src/lib/loading.svelte.ts');
		for (const host of ['localhost:5173', 'en.localhost:5173']) {
			const { location } = setup(host);
			expect(localizeHref('/cart', 'fr')).toBe('//fr.localhost:5173/cart');
			await setLocale('fr');
			expect(location.href).toBe('https://fr.localhost:5173/about?x=1');
			setLoadingLocale(undefined);
			vi.unstubAllGlobals();
		}
	});

	it("does nothing on a host that is already the locale's", async () => {
		const { isLoadingLocale } = await import('../../src/lib/loading.svelte.ts');
		const { location } = setup('en.example.com');
		await setLocale('en');
		expect(location.href).toBe('https://en.example.com/about?x=1');
		expect(isLoadingLocale()).toBe(false);
		vi.unstubAllGlobals();
	});
});

describe('localizeHref()', () => {
	const use = (mode: 'path' | 'cookie' | 'domain', active: string | undefined) => {
		setCurrentConfig(
			normalizeConfig({
				mode,
				defaultLocale: 'en',
				locales: {
					en: { domains: ['example.com'] },
					fr: { domains: ['example.fr'] },
					'fr-CA': { parent: 'fr' }
				}
			})
		);
		setClientLocaleAccessor(() => active);
	};

	it('path mode: prefixes for the active or given locale, replacing any prefix', () => {
		use('path', 'fr');
		expect(localizeHref('/cart?x=1#h')).toBe('/fr/cart?x=1#h');
		expect(localizeHref('/')).toBe('/fr');
		expect(localizeHref('/fr/cart', 'fr-CA')).toBe('/fr-CA/cart');
		use('path', 'en');
		expect(localizeHref('/fr/cart')).toBe('/cart');
	});

	it("path mode: names the default locale from another one, so it isn't localized back", () => {
		use('path', 'fr');
		// `/en/cart` redirects to `/cart`; a bare `/cart` would be taken for an unlocalized link.
		expect(localizeHref('/fr/cart?x#h', 'en')).toBe('/en/cart?x#h');
		expect(localizeHref('/', 'en')).toBe('/en');
		// Where `/en/…` is a 404, the canonical URL is all there is.
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				defaultLocalePath: '404',
				locales: { en: {}, fr: {} }
			})
		);
		expect(localizeHref('/fr/cart', 'en')).toBe('/cart');
	});

	it('cookie mode: adds ?lang= for another locale only, and drops a stale one', () => {
		use('cookie', 'fr');
		expect(localizeHref('/cart?x=1#h')).toBe('/cart?x=1#h');
		expect(localizeHref('/cart?x=1&lang=de#h', 'en')).toBe('/cart?x=1&lang=en#h');
		// `?lang=en` on a French page would switch to English.
		expect(localizeHref('/cart?lang=en&x=1#h')).toBe('/cart?x=1#h');
	});

	it("domain mode: links to the locale's own domain", () => {
		use('domain', 'en');
		expect(localizeHref('/cart')).toBe('/cart');
		expect(localizeHref('/cart?x=1', 'fr')).toBe('//example.fr/cart?x=1');
		// fr-CA only inherits fr's domain, which belongs to fr: no URL of its own.
		expect(localizeHref('/cart', 'fr-CA')).toBe('/cart');
	});

	it('leaves other hrefs alone and warns on unknown locales', () => {
		use('path', 'fr');
		for (const href of ['https://x.com/a', '//cdn.x.com/a', 'about', '#top', 'mailto:a@b.c']) {
			expect(localizeHref(href)).toBe(href);
		}
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(localizeHref('/cart', 'de')).toBe('/cart');
		expect(warn.mock.calls[0][0]).toContain('unknown-locale');
	});
});
