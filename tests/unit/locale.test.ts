import { beforeEach, describe, expect, it, vi } from 'vitest';

// Stub the SvelteKit alias (unresolvable in a plain node vitest env) and the
// rune-using context module (`$state` needs Svelte compilation). Both stubs
// are harmless for the two warning branches we're testing — they short-circuit
// with `return` before ever touching these modules.
vi.mock('$app/navigation', () => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {})
}));
vi.mock('../../src/lib/client.svelte.ts', () => ({
	setupI18n: () => {},
	setActiveCode: vi.fn()
}));

import { setClientLocaleAccessor, setServerLocaleAccessor } from '../../src/lib/active-locale.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import {
	getCurrentLocale,
	getDefaultLocale,
	getLocales,
	localizeHref,
	setLocale
} from '../../src/lib/locale.ts';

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
	it('a slower, earlier switch does not overwrite a later one', async () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {}, es: {} } })
		);
		const nav = await import('$app/navigation');
		const client = await import('../../src/lib/client.svelte.ts');
		const { isLoadingLocale } = await import('../../src/lib/loading.svelte.ts');
		const location = { pathname: '/', search: '', hash: '' };
		vi.stubGlobal('window', { location });
		let releaseFirst!: () => void;
		vi.mocked(nav.goto)
			.mockImplementationOnce(() => new Promise<void>((r) => (releaseFirst = r)))
			.mockImplementationOnce(async (target) => {
				location.pathname = String(target);
			});
		vi.mocked(client.setActiveCode).mockClear();

		const first = setLocale('fr');
		await setLocale('es');
		expect(client.setActiveCode).toHaveBeenLastCalledWith('es');
		expect(isLoadingLocale()).toBe(false);

		releaseFirst();
		await first;
		expect(client.setActiveCode).toHaveBeenCalledTimes(1);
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
