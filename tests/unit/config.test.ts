import { AsyncLocalStorage } from 'node:async_hooks';
import { beforeAll, describe, expect, it } from 'vitest';
import { fallbackChain, normalizeConfig } from '../../src/lib/config.ts';
import { setStorage, type RequestI18nState } from '../../src/lib/ssr-store.ts';

beforeAll(() => {
	// Install an ALS-backed storage so runWithI18n actually scopes state.
	// Mirrors what hooks.ts does at module load on the server.
	const als = new AsyncLocalStorage<RequestI18nState>();
	setStorage({
		run: (state, fn) => als.run(state, fn),
		getStore: () => als.getStore()
	});
});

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
				defaultLocale: 'de',
				locales: { en: {} }
			})
		).toThrow(/defaultLocale/);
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

describe('getCurrentConfig — ALS vs singleton precedence', () => {
	it('returns the ALS-scoped config when one is active, ignoring the singleton', async () => {
		const { setCurrentConfig, getCurrentConfig, peekCurrentConfig } =
			await import('../../src/lib/config.ts');
		const { runWithI18n } = await import('../../src/lib/ssr-store.ts');

		const singleton = normalizeConfig({
			defaultLocale: 'en',
			locales: { en: {}, fr: {} }
		});
		const scoped = normalizeConfig({
			defaultLocale: 'en',
			locales: { en: {}, es: {} }
		});
		setCurrentConfig(singleton);

		runWithI18n({ locale: 'es', config: scoped }, () => {
			expect(getCurrentConfig()).toBe(scoped);
			expect(peekCurrentConfig()).toBe(scoped);
		});

		// Outside the scope, the singleton wins again.
		expect(getCurrentConfig()).toBe(singleton);
		expect(peekCurrentConfig()).toBe(singleton);
	});

	it('falls back to singleton when ALS scope has no config field', async () => {
		const { setCurrentConfig, getCurrentConfig } = await import(
			'../../src/lib/config.ts'
		);
		const { runWithI18n } = await import('../../src/lib/ssr-store.ts');

		const singleton = normalizeConfig({
			defaultLocale: 'en',
			locales: { en: {} }
		});
		setCurrentConfig(singleton);

		runWithI18n({ locale: 'en' }, () => {
			expect(getCurrentConfig()).toBe(singleton);
		});
	});
});
