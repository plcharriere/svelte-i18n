import { describe, expect, it } from 'vitest';
import { fallbackChain, normalizeConfig } from '../../src/lib/config.ts';

describe('normalizeConfig — defaults', () => {
	it('applies all documented defaults when only locales is given', () => {
		const resolved = normalizeConfig({ locales: { en: {} } });
		expect(resolved.mode).toBe('path');
		expect(resolved.defaultLocale).toBe('en');
		expect(resolved.defaultLocalePath).toBe('redirect');
		expect(resolved.strict).toBe(false);
		expect(resolved.cookieName).toBe('locale');
		expect(resolved.domainFallback).toBe('default');
		expect(resolved.seo).toBe(true);
		expect(resolved.syncTabs).toBe(true);
		expect(resolved.syncChannel).toBe('svelte-i18n');
	});

	it('honors explicitly-set values over defaults', () => {
		const resolved = normalizeConfig({
			mode: 'cookie',
			defaultLocalePath: '404',
			strict: true,
			cookieName: 'lang',
			domainFallback: '404',
			seo: false,
			syncTabs: false,
			syncChannel: 'my-app',
			locales: { en: {} }
		});
		expect(resolved.mode).toBe('cookie');
		expect(resolved.defaultLocalePath).toBe('404');
		expect(resolved.strict).toBe(true);
		expect(resolved.cookieName).toBe('lang');
		expect(resolved.domainFallback).toBe('404');
		expect(resolved.seo).toBe(false);
		expect(resolved.syncTabs).toBe(false);
		expect(resolved.syncChannel).toBe('my-app');
	});
});

describe('normalizeConfig', () => {
	it('defaults defaultLocale to en when supported', () => {
		const resolved = normalizeConfig({
			mode: 'path',
			locales: { en: { label: 'English' }, fr: { label: 'French' } }
		});
		expect(resolved.defaultLocale).toBe('en');
	});

	it('rejects a defaultLocale that is not in locales', () => {
		expect(() =>
			normalizeConfig({
				mode: 'path',
				// @ts-expect-error — also a compile-time error: not one of the codes in `locales`
				defaultLocale: 'de',
				locales: { en: {} }
			})
		).toThrow(/defaultLocale/);
	});

	it('rejects a parent that is not in locales', () => {
		expect(() =>
			normalizeConfig({ defaultLocale: 'en', locales: { en: {}, 'en-GB': { parent: 'eng' } } })
		).toThrow(/Locale "en-GB" has parent "eng"/);
		// `Object.prototype` keys are not locales either.
		expect(() =>
			normalizeConfig({ defaultLocale: 'en', locales: { en: {}, 'en-GB': { parent: 'constructor' } } })
		).toThrow(/parent "constructor"/);
	});

	it('inherits metadata from parent when missing', () => {
		const resolved = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { label: 'English', nativeLabel: 'English' },
				'en-GB': { parent: 'en', label: 'English (UK)' },
				ar: { label: 'Arabic', nativeLabel: 'Arabic', rtl: true },
				'ar-AE': { parent: 'ar', label: 'Arabic (AE)' }
			}
		});
		expect(resolved.locales['en-GB'].nativeLabel).toBe('English');
		expect(resolved.locales['en-GB'].rtl).toBe(false);
		expect(resolved.locales['ar-AE'].nativeLabel).toBe('Arabic');
		expect(resolved.locales['ar-AE'].rtl).toBe(true);
	});

	it('rtl defaults to false', () => {
		const resolved = normalizeConfig({
			mode: 'path',
			locales: { en: {} }
		});
		expect(resolved.locales.en.rtl).toBe(false);
	});

	it('does not loop on cyclic parent chains', () => {
		expect(() =>
			normalizeConfig({
				mode: 'path',
				defaultLocale: 'en',
				locales: {
					en: {},
					a: { parent: 'b' },
					b: { parent: 'a' }
				}
			})
		).not.toThrow();
	});

	it('codes lists every configured locale', () => {
		const resolved = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: {}, fr: {}, ar: {} }
		});
		expect(resolved.codes.sort()).toEqual(['ar', 'en', 'fr']);
	});

	it('loaders map captures every locale that declared one', () => {
		const enLoad = async () => ({ default: {} });
		const frLoad = async () => ({ default: {} });
		const resolved = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: enLoad },
				fr: { load: frLoad },
				es: {}
			}
		});
		expect(resolved.loaders.en).toBe(enLoad);
		expect(resolved.loaders.fr).toBe(frLoad);
		expect(resolved.loaders.es).toBeUndefined();
	});
});

describe('fallbackChain', () => {
	it('walks parent links to the default', () => {
		const resolved = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: {},
				pt: {},
				'pt-BR': { parent: 'pt' }
			}
		});
		expect(fallbackChain('pt-BR', resolved)).toEqual(['pt-BR', 'pt', 'en']);
		expect(fallbackChain('en', resolved)).toEqual(['en']);
		expect(fallbackChain('pt', resolved)).toEqual(['pt', 'en']);
	});

	it('avoids duplicate default entries when chain already ends on default', () => {
		const resolved = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: {}, 'en-GB': { parent: 'en' } }
		});
		expect(fallbackChain('en-GB', resolved)).toEqual(['en-GB', 'en']);
	});
});

describe('normalizeConfig — options checked at setup', () => {
	const locales = { en: {} };
	it('seo takes a boolean or options', () => {
		expect(normalizeConfig({ locales, seo: { origin: 'https://x.test/', keepParams: ['page'] } })).toMatchObject({
			seo: true,
			seoOrigin: 'https://x.test',
			seoKeepParams: ['page']
		});
		for (const origin of ['x.test', 'https://x.test/app', 'ftp://x.test', '']) {
			expect(() => normalizeConfig({ locales, seo: { origin } }), origin).toThrow(/seo\.origin/);
		}
	});
	it('domains must be hosts, as a URL has them', () => {
		const setup = (...domains: string[]) =>
			normalizeConfig({ mode: 'domain', locales: { en: { domains }, 'en-GB': { parent: 'en' } } });
		for (const domain of ['https://example.fr', 'example.es/', 'example.fr/fr', '//example.fr', '*.example.com', 'a b.fr', 'me@example.fr', 'example.fr?x', 'example.fr:x', '']) {
			expect(() => setup('example.com', domain), domain).toThrow(/Locale "en" has domain .*"example\.com"/s);
		}
		// Compared with a request's host, which is lowercase, in punycode, and without a default port.
		const { locales } = setup('Example.com:443', 'example.org:80', 'exämple.fr', 'fr.localhost:5173', '[::1]:3000');
		const hosts = ['example.com', 'example.org', 'xn--exmple-cua.fr', 'fr.localhost:5173', '[::1]:3000'];
		expect(locales.en.domains).toEqual(hosts);
		expect(locales['en-GB'].domains).toEqual(hosts);
		// Only domain mode uses them.
		expect(() => normalizeConfig({ locales: { en: { domains: ['https://x'] } } })).not.toThrow();
	});
	it('cookieOptions has safe defaults, and refuses what would break the cookie', () => {
		const year = 60 * 60 * 24 * 365;
		expect(normalizeConfig({ locales }).cookieOptions).toEqual({ path: '/', sameSite: 'lax', maxAge: year });
		const own = { path: '/app', domain: 'example.com', sameSite: 'none', maxAge: 60 } as const;
		expect(normalizeConfig({ locales, cookieOptions: own }).cookieOptions).toEqual(own);
		for (const bad of [
			{ path: 'app' },
			{ path: '/a; Domain=x' },
			{ domain: 'https://example.com' },
			{ domain: 'x; Path=/' },
			{ sameSite: 'Lax; x' as 'lax' },
			{ maxAge: NaN },
			{ maxAge: '60' as unknown as number }
		]) {
			expect(() => normalizeConfig({ locales, cookieOptions: bad }), JSON.stringify(bad)).toThrow(
				`cookieOptions.${Object.keys(bad)[0]}`
			);
		}
	});
	it('timeZone must be one Intl knows', () => {
		expect(normalizeConfig({ locales, timeZone: 'Europe/Paris' }).timeZone).toBe('Europe/Paris');
		expect(() => normalizeConfig({ locales, timeZone: 'Paris' })).toThrow(/timeZone "Paris"/);
	});
});

describe('normalizeConfig — locale code validity', () => {
	it('warns about codes that are not BCP 47 tags, naming the tag used for formatting', async () => {
		const { vi } = await import('vitest');
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		normalizeConfig({ defaultLocale: 'en', locales: { en: {}, zh_TW: {}, 'de-CH': {} } });
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toMatch(/invalid-locale-code: "zh_TW".*"zh-TW"/);
		warn.mockRestore();
	});

	it('respects warnings: false and strict: true for invalid-locale-code', async () => {
		const { vi } = await import('vitest');
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		normalizeConfig({ defaultLocale: 'en', warnings: false, locales: { en: {}, zh_TW: {} } });
		expect(warn).not.toHaveBeenCalled();
		expect(() =>
			normalizeConfig({ defaultLocale: 'en', strict: true, locales: { en: {}, zh_TW: {} } })
		).toThrow(/invalid-locale-code/);
		warn.mockRestore();
	});
});
