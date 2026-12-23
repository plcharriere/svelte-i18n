import { describe, expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { getSeoLinks } from '../../src/lib/seo.ts';
import type { SeoOptions } from '../../src/lib/types.ts';
import { clearReportedWarnings } from '../../src/lib/warnings.ts';

describe('getSeoLinks', () => {
	it('path mode generates locale-prefixed URLs', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {}, 'en-GB': { parent: 'en' } }
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/fr/about', locale: 'fr' })!;
		expect(seo.canonical).toBe('https://example.com/fr/about');
		// Default locale is always unprefixed — one canonical form per page.
		expect(seo.alternates).toEqual([
			{ hreflang: 'en', href: 'https://example.com/about' },
			{ hreflang: 'fr', href: 'https://example.com/fr/about' },
			{ hreflang: 'en-GB', href: 'https://example.com/en-GB/about' }
		]);
		expect(seo.xDefault).toBe('https://example.com/about');
	});

	it('cookie mode generates ?lang= URLs', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'cookie',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {}, 'en-GB': { parent: 'en' } }
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/about?lang=fr', locale: 'fr' })!;
		expect(seo.canonical).toBe('https://example.com/about?lang=fr');
		expect(seo.xDefault).toBe('https://example.com/about');
		// Default locale has no ?lang= — it's the unparameterized canonical form.
		expect(seo.alternates[0]).toEqual({
			hreflang: 'en',
			href: 'https://example.com/about'
		});
	});

	it('domain mode uses configured domains', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				seo: true,
				defaultLocale: 'en',
				locales: {
					en: { domains: ['example.com'] },
					fr: { domains: ['example.fr'] }
				}
			})
		);
		const seo = getSeoLinks({ url: 'https://example.fr/about', locale: 'fr' })!;
		expect(seo.canonical).toBe('https://example.fr/about');
		expect(seo.alternates).toContainEqual({
			hreflang: 'fr',
			href: 'https://example.fr/about'
		});
		expect(seo.alternates).toContainEqual({
			hreflang: 'en',
			href: 'https://example.com/about'
		});
	});

	it('returns undefined when seo is disabled', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: { en: {}, fr: {} },
				seo: false
			})
		);
		expect(
			getSeoLinks({ url: 'https://example.com/fr/about', locale: 'fr' })
		).toBeUndefined();
	});

	it('path mode at root canonicalises to the unprefixed default URL', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/', locale: 'en' })!;
		expect(seo.canonical).toBe('https://example.com/');
		// `/fr`, not `/fr/`: under SvelteKit's default `trailingSlash: 'never'` the latter 308s.
		expect(seo.alternates).toContainEqual({
			hreflang: 'fr',
			href: 'https://example.com/fr'
		});
	});

	it('path mode keeps the trailing slash of a locale root served with one', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {}, es: {} }
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/fr/', locale: 'fr' })!;
		expect(seo.canonical).toBe('https://example.com/fr/');
		expect(seo.alternates).toContainEqual({ hreflang: 'es', href: 'https://example.com/es/' });
		expect(seo.xDefault).toBe('https://example.com/');
		// Non-root paths keep whatever slash they have.
		const about = getSeoLinks({ url: 'https://example.com/fr/about/', locale: 'fr' })!;
		expect(about.xDefault).toBe('https://example.com/about/');
	});

	it('path mode strips the locale prefix from the canonical path', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		// Same canonical regardless of which prefix the request used.
		const fromFr = getSeoLinks({ url: 'https://example.com/fr/about', locale: 'fr' })!;
		const fromEn = getSeoLinks({ url: 'https://example.com/about', locale: 'en' })!;
		expect(fromFr.xDefault).toBe('https://example.com/about');
		expect(fromEn.xDefault).toBe('https://example.com/about');
	});

	it('domain mode: omits locales that have no domain of their own', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				seo: true,
				defaultLocale: 'en',
				locales: {
					en: { domains: ['example.com'] },
					fr: { domains: ['example.fr'] },
					ar: {}
				}
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/about', locale: 'en' })!;
		// `ar` has no URL; an alternate pointing at the request URL would claim the English page
		// is the Arabic version.
		expect(seo.alternates.map((a) => a.hreflang)).toEqual(['en', 'fr']);
	});

	it('domain mode: a variant inheriting its parent domains gets no alternate', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				seo: true,
				defaultLocale: 'en',
				locales: {
					'en-GB': { parent: 'en' },
					en: { domains: ['example.com'] },
					fr: { domains: ['example.fr'] }
				}
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/about', locale: 'en' })!;
		expect(seo.alternates).toEqual([
			{ hreflang: 'en', href: 'https://example.com/about' },
			{ hreflang: 'fr', href: 'https://example.fr/about' }
		]);
	});

	it('accepts a URL object for url', () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		const seo = getSeoLinks({ url: new URL('https://example.com/fr/about'), locale: 'fr' })!;
		expect(seo.canonical).toBe('https://example.com/fr/about');
	});

	it('uses getActiveLocale when locale is omitted', async () => {
		const { setServerLocaleAccessor } = await import(
			'../../src/lib/active-locale.ts');
		setServerLocaleAccessor(() => 'fr');
		setCurrentConfig(
			normalizeConfig({
				mode: 'path',
				seo: true,
				defaultLocale: 'en',
				locales: { en: {}, fr: {} }
			})
		);
		const seo = getSeoLinks({ url: 'https://example.com/fr/about' })!;
		expect(seo.canonical).toBe('https://example.com/fr/about');
		setServerLocaleAccessor(() => undefined);
	});
});

describe('getSeoLinks — fragments', () => {
	it('drops the #hash a browser URL carries, in every mode', () => {
		for (const mode of ['path', 'cookie', 'domain'] as const) {
			setCurrentConfig(
				normalizeConfig({
					mode,
					defaultLocale: 'en',
					locales: { en: { domains: ['example.com'] }, fr: { domains: ['example.fr'] } }
				})
			);
			const seo = getSeoLinks({ url: 'https://example.com/about?q=1#team', locale: 'fr' })!;
			const urls = [seo.canonical, seo.xDefault, ...seo.alternates.map((a) => a.href)];
			expect(urls.filter((u) => u?.includes('#') || u?.includes('q=1'))).toEqual([]);
		}
	});
});

describe('getSeoLinks — origin and kept parameters', () => {
	const locales = { en: { domains: ['example.com'] }, fr: { domains: ['example.fr'] } };
	const links = (mode: 'path' | 'cookie' | 'domain', url: string, seo: boolean | SeoOptions) => {
		setCurrentConfig(normalizeConfig({ mode, defaultLocale: 'en', locales, seo }));
		const { canonical, alternates, xDefault } = getSeoLinks({ url, locale: 'fr' })!;
		return [canonical, ...alternates.map((a) => a.href), xDefault];
	};
	const origin = 'https://example.com';

	it("replaces the request's origin; only its protocol in domain mode", () => {
		expect(links('path', 'http://10.0.3.7:3000/fr/a', { origin })).toEqual([
			'https://example.com/fr/a', 'https://example.com/a', 'https://example.com/fr/a', 'https://example.com/a'
		]);
		expect(links('cookie', 'http://localhost:3000/a?lang=fr', { origin })).toEqual([
			'https://example.com/a?lang=fr', 'https://example.com/a', 'https://example.com/a?lang=fr', 'https://example.com/a'
		]);
		expect(links('domain', 'http://example.fr/a', { origin })).toEqual([
			'https://example.fr/a', 'https://example.com/a', 'https://example.fr/a', 'https://example.com/a'
		]);
	});

	it('keeps the parameters that make another page', () => {
		const seo = { keepParams: ['page', 'lang'] };
		expect(links('path', 'http://x/fr/blog?utm=1&page=3', seo)[0]).toBe('http://x/fr/blog?page=3');
		expect(links('cookie', 'http://x/blog?page=3&lang=fr', seo)).toEqual([
			'http://x/blog?page=3&lang=fr', 'http://x/blog?page=3', 'http://x/blog?page=3&lang=fr', 'http://x/blog?page=3'
		]);
	});

	it("warns once, even in strict mode without throwing, about SvelteKit's prerender origin", () => {
		clearReportedWarnings();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		setCurrentConfig(normalizeConfig({ strict: true, locales: { en: {} } }));
		for (const p of ['a', 'b']) getSeoLinks({ url: `http://sveltekit-prerender/${p}`, locale: 'en' });
		expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('seo-origin')]);
		warn.mockClear();
		clearReportedWarnings();
		expect(links('path', 'http://sveltekit-prerender/fr/a', { origin })[0]).toBe('https://example.com/fr/a');
		// Right URLs, but SvelteKit's crawler takes them for another site's and skips the pages.
		expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('can miss the translated pages')]);
		warn.mockRestore();
	});
});

describe('getSeoLinks — hreflang', () => {
	it('is a valid language tag even when the locale code is not (zh_TW)', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		setCurrentConfig(normalizeConfig({ defaultLocale: 'en', locales: { en: {}, zh_TW: {} } }));
		const seo = getSeoLinks({ url: 'https://x.test/about', locale: 'en' })!;
		expect(seo.alternates[1]).toEqual({ hreflang: 'zh-TW', href: 'https://x.test/zh_TW/about' });
		warn.mockRestore();
	});
});

describe('getSeoLinks — ports in domain mode', () => {
	it("uses each domain's own port, not the request's", () => {
		setCurrentConfig(
			normalizeConfig({
				mode: 'domain',
				defaultLocale: 'en',
				locales: { en: { domains: ['example.com:8080'] }, fr: { domains: ['example.fr'] } }
			})
		);
		const seo = getSeoLinks({ url: 'http://example.com:8080/about', locale: 'en' })!;
		expect(seo.alternates.map((a) => a.href)).toEqual([
			'http://example.com:8080/about',
			'http://example.fr/about'
		]);
	});
});

describe('getSeoLinks — load dependency tracking and cookie query params', () => {
	it('reads the url even with seo: false (so the layout load re-runs on navigation)', () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'path', seo: false, defaultLocale: 'en', locales: { en: {} } })
		);
		const url = new URL('https://example.com/cart');
		let reads = 0;
		Object.defineProperty(url, 'pathname', {
			get: () => {
				reads++;
				return '/cart';
			}
		});
		expect(getSeoLinks({ url })).toBeUndefined();
		expect(reads).toBeGreaterThan(0);
	});

	it('cookie mode keeps only lang in canonical and alternates', () => {
		setCurrentConfig(
			normalizeConfig({ mode: 'cookie', seo: true, defaultLocale: 'en', locales: { en: {}, fr: {} } })
		);
		const seo = getSeoLinks({ url: 'https://example.com/about?utm_source=x&lang=fr', locale: 'fr' })!;
		expect(seo.canonical).toBe('https://example.com/about?lang=fr');
		expect(seo.xDefault).toBe('https://example.com/about');
	});
});
