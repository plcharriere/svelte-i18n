import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localeFromHeader } from '../../src/lib/accept-language.ts';
import { normalizeConfig } from '../../src/lib/config.ts';
import { resolveActiveLocale } from '../../src/lib/resolver.ts';
import type { LocalesMap } from '../../src/lib/types.ts';

const config = (codes: string[], defaultLocale = codes[0]) =>
	normalizeConfig({
		mode: 'cookie',
		detectLocale: true,
		defaultLocale,
		locales: Object.fromEntries(codes.map((c) => [c, {}])) as LocalesMap
	});

afterEach(() => vi.restoreAllMocks());

describe('localeFromHeader()', () => {
	const site = config(['en', 'en-GB', 'fr', 'pt-BR', 'ar']);
	it.each([
		['fr', 'fr'],
		['FR-ch, fr;q=0.9, en;q=0.8', 'fr'],
		['en-GB,en;q=0.9', 'en-GB'],
		['en-AU', 'en'],
		['pt-PT', 'pt-BR'], // the same language, for want of the exact one
		['de, en-GB;q=0.7, fr;q=0.9', 'fr'], // by preference, not by order
		['de;q=1, fr ; q=0.5', 'fr'],
		['fr;q=0, ar', 'ar'], // q=0: not acceptable
		['*, fr;q=0.1', 'fr'],
		['de', undefined],
		['*', undefined],
		['', undefined],
		[null, undefined],
		['fr;q=abc, ar;q=0.2', 'ar'],
		['!!, constructor, __proto__, fr', 'fr']
	])('%s -> %s', (header, code) => {
		expect(localeFromHeader(header, site)).toBe(code);
	});

	it('prefers the script the visitor reads', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {}); // zh_TW is not a language tag
		const chinese = config(['en', 'zh-CN', 'zh_TW']);
		expect(localeFromHeader('zh-TW', chinese)).toBe('zh_TW');
		expect(localeFromHeader('zh-Hant-HK', chinese)).toBe('zh_TW');
		expect(localeFromHeader('zh', chinese)).toBe('zh-CN');
		expect(localeFromHeader('zh-HK', config(['en', 'zh', 'zh-Hant']))).toBe('zh-Hant');
		expect(localeFromHeader('zh-TW', config(['en', 'zh-CN']))).toBe('zh-CN'); // better than English
	});

	it('prefers the default locale among variants of the language', () => {
		expect(localeFromHeader('en', config(['en-GB', 'en-US'], 'en-US'))).toBe('en-US');
	});

	it('reads only the first languages of an endless header, quickly', () => {
		const start = performance.now();
		expect(localeFromHeader('de,'.repeat(50000) + 'fr', site)).toBeUndefined();
		expect(performance.now() - start).toBeLessThan(50);
	});
});

describe('detectLocale', () => {
	const visit = (
		options: { mode?: 'path' | 'cookie' | 'domain'; detectLocale?: boolean },
		{ url = 'http://x/a', cookie }: { url?: string; cookie?: string } = {}
	) =>
		resolveActiveLocale(
			{
				url: new URL(url),
				cookies: { get: () => cookie },
				request: new Request(url, { headers: { 'accept-language': 'fr' } })
			} as unknown as RequestEvent,
			normalizeConfig({ mode: 'cookie', locales: { en: {}, fr: {}, es: {} }, ...options })
		);

	it('is used in cookie mode, when asked for, without a cookie or ?lang=, and sets no cookie', () => {
		const on = { detectLocale: true };
		expect(visit(on)).toEqual({ code: 'fr', persistCookie: undefined });
		expect(visit(on, { cookie: 'en' }).code).toBe('en');
		expect(visit(on, { cookie: 'removed-locale' }).code).toBe('fr');
		expect(visit(on, { url: 'http://x/a?lang=es' })).toEqual({ code: 'es', persistCookie: 'es' });
		expect(visit({}).code).toBe('en');
		// The URL decides in the other modes.
		expect(visit({ mode: 'path', detectLocale: true }).code).toBe('en');
		expect(visit({ mode: 'domain', detectLocale: true }).code).toBe('en');
	});
});
