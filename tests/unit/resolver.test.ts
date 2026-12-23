import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { normalizeConfig } from '../../src/lib/config.ts';
import {
	resolveActiveLocale,
	resolveCookieLocale,
	domainForLocale,
	resolveDomainLocale,
	resolvePathLocale
} from '../../src/lib/resolver.ts';

// extractPathLocale itself is exhaustively tested in path-locale.test.ts.
// This file focuses on the resolver layer that consumes it.

const pathConfig = normalizeConfig({
	mode: 'path',
	defaultLocale: 'en',
	locales: {
		en: {},
		fr: {},
		'en-GB': { parent: 'en' }
	}
});

describe('resolvePathLocale', () => {
	it('returns default when no prefix', () => {
		expect(resolvePathLocale({ url: new URL('http://x/about') } as RequestEvent, pathConfig)).toBe('en');
	});
	it('returns prefix locale', () => {
		expect(resolvePathLocale({ url: new URL('http://x/fr/about') } as RequestEvent, pathConfig)).toBe('fr');
	});
});

describe('resolveDomainLocale', () => {
	const domainConfig = normalizeConfig({
		mode: 'domain',
		defaultLocale: 'en',
		locales: {
			en: { domains: ['example.com', 'en.example.com'] },
			fr: { domains: ['example.fr'] }
		}
	});

	it('matches by host', () => {
		expect(resolveDomainLocale(new URL('https://example.fr/'), domainConfig)).toBe('fr');
		expect(resolveDomainLocale(new URL('https://example.com/'), domainConfig)).toBe('en');
	});

	it('returns null for unknown host', () => {
		expect(resolveDomainLocale(new URL('https://other.com/'), domainConfig)).toBeNull();
	});
});

// Minimal `RequestEvent` stub with just the fields `resolveCookieLocale` reads.
// Full-type casting keeps the test payload small without pulling the whole
// SvelteKit shape.
function mockEvent({
	search = '',
	cookie
}: { search?: string; cookie?: string } = {}): RequestEvent {
	const url = new URL(`http://example.com/about${search}`);
	return {
		url,
		cookies: {
			get: (name: string) =>
				cookie && name === 'locale' ? cookie : undefined
		}
	} as unknown as RequestEvent;
}

describe('resolveCookieLocale', () => {
	const cookieConfig = normalizeConfig({
		mode: 'cookie',
		defaultLocale: 'en',
		locales: { en: {}, fr: {}, pt: {} }
	});

	it('returns the default when nothing is set', () => {
		expect(resolveCookieLocale(mockEvent(), cookieConfig)).toEqual({
			code: 'en'
		});
	});

	it('reads the cookie when the query string is absent', () => {
		expect(
			resolveCookieLocale(mockEvent({ cookie: 'fr' }), cookieConfig)
		).toEqual({ code: 'fr' });
	});

	it('?lang wins over the cookie and is persisted', () => {
		const res = resolveCookieLocale(
			mockEvent({ search: '?lang=pt', cookie: 'fr' }),
			cookieConfig
		);
		expect(res).toEqual({ code: 'pt', persist: 'pt' });
	});

	it('ignores an invalid ?lang value and falls back to the cookie', () => {
		const res = resolveCookieLocale(
			mockEvent({ search: '?lang=xx', cookie: 'fr' }),
			cookieConfig
		);
		expect(res).toEqual({ code: 'fr' });
	});

	it('reads no ?lang while prerendering, where url.searchParams throws', () => {
		const event = mockEvent({ cookie: 'fr' });
		Object.defineProperty(event.url, 'searchParams', {
			get() {
				throw new Error('Cannot access url.searchParams on a page with prerendering enabled');
			}
		});
		expect(resolveCookieLocale(event, cookieConfig)).toEqual({ code: 'fr' });
	});

	it('ignores an invalid cookie and falls back to the default', () => {
		const res = resolveCookieLocale(
			mockEvent({ cookie: 'xx' }),
			cookieConfig
		);
		expect(res).toEqual({ code: 'en' });
	});
});

describe('resolveActiveLocale', () => {
	it('dispatches to path mode', () => {
		const res = resolveActiveLocale(
			{ url: new URL('http://x/fr/about') } as RequestEvent,
			pathConfig
		);
		expect(res).toEqual({ code: 'fr' });
	});

	it('dispatches to cookie mode with persist flag', () => {
		const cookieConfig = normalizeConfig({
			mode: 'cookie',
			defaultLocale: 'en',
			locales: { en: {}, fr: {} }
		});
		const res = resolveActiveLocale(
			mockEvent({ search: '?lang=fr' }),
			cookieConfig
		);
		expect(res).toEqual({ code: 'fr', persistCookie: 'fr' });
	});

	it('dispatches to domain mode and flags rejected on unknown host', () => {
		const strictDomain = normalizeConfig({
			mode: 'domain',
			defaultLocale: 'en',
			domainFallback: '404',
			locales: { en: { domains: ['example.com'] } }
		});
		const res = resolveActiveLocale(
			{ url: new URL('https://other.com/') } as RequestEvent,
			strictDomain
		);
		expect(res.rejected).toBe(true);
	});

	it('domain mode with fallback=default returns default without rejecting', () => {
		const lenientDomain = normalizeConfig({
			mode: 'domain',
			defaultLocale: 'en',
			locales: { en: { domains: ['example.com'] } }
		});
		const res = resolveActiveLocale(
			{ url: new URL('https://other.com/') } as RequestEvent,
			lenientDomain
		);
		expect(res).toEqual({ code: 'en' });
	});
});

describe('domain ownership with inherited domains', () => {
	// `en-GB` is declared first and inherits `en`'s domains (metadata inheritance).
	const cfg = normalizeConfig({
		mode: 'domain',
		defaultLocale: 'en',
		locales: {
			'en-GB': { parent: 'en' },
			en: { domains: ['Example.com'] },
			'fr-CA': { parent: 'fr', domains: ['example.ca'] },
			fr: { domains: ['example.fr'] }
		}
	});

	it('maps a host to the locale that owns it, whatever the declaration order', () => {
		expect(resolveDomainLocale(new URL('https://example.com/'), cfg)).toBe('en');
		expect(resolveDomainLocale(new URL('https://example.ca/'), cfg)).toBe('fr-CA');
		expect(resolveDomainLocale(new URL('https://example.fr/'), cfg)).toBe('fr');
	});

	it('matches hosts case-insensitively', () => {
		expect(resolveDomainLocale(new URL('https://EXAMPLE.com/'), cfg)).toBe('en');
	});

	it('domainForLocale returns only domains that resolve back to the locale', () => {
		expect(domainForLocale('en', cfg)).toBe('example.com');
		expect(domainForLocale('en-GB', cfg)).toBeUndefined();
		expect(domainForLocale('fr-CA', cfg)).toBe('example.ca');
	});
});

describe('domain mode on localhost', () => {
	const cfg = normalizeConfig({
		mode: 'domain',
		defaultLocale: 'en',
		domainFallback: '404',
		locales: {
			en: { domains: ['example.com'] },
			'en-GB': { parent: 'en' },
			fr: { domains: ['example.fr', 'localhost:5174'] },
			'pt-BR': { domains: ['example.com.br'] }
		}
	});
	const at = (host: string) => resolveDomainLocale(new URL(`http://${host}/`), cfg);

	it('gives each locale its own host, on any port, without configuration', () => {
		expect(at('en.localhost:5173')).toBe('en');
		expect(at('fr.localhost')).toBe('fr');
		expect(at('pt-BR.localhost:4173')).toBe('pt-BR');
		expect(at('en-gb.localhost:4173')).toBe('en-GB');
	});

	it('leaves the rest to the configuration', () => {
		for (const host of ['localhost:5173', 'xx.localhost', 'a.fr.localhost', 'fr.localhost.example.com', 'constructor.localhost']) {
			expect(at(host), host).toBeNull();
		}
		expect(at('localhost:5174')).toBe('fr');
	});

	it('stays on localhost, and on its port, when switching from there', () => {
		expect(domainForLocale('fr', cfg, 'localhost:5173')).toBe('fr.localhost:5173');
		expect(domainForLocale('fr', cfg, 'en.localhost:5174')).toBe('localhost:5174');
		expect(domainForLocale('pt-BR', cfg, 'EN.localhost')).toBe('pt-br.localhost');
		expect(domainForLocale('fr', cfg, 'example.com')).toBe('example.fr');
		// No domain of its own: the switch wouldn't work in production either.
		expect(domainForLocale('en-GB', cfg, 'localhost:5173')).toBeUndefined();
	});
});

describe('Object.prototype keys are not locales', () => {
	const cookieCfg = normalizeConfig({ mode: 'cookie', defaultLocale: 'en', locales: { en: {}, fr: {} } });
	const evt = (url: string, cookie?: string) =>
		({
			url: new URL(url),
			cookies: { get: () => cookie }
		}) as unknown as RequestEvent;

	it('ignores ?lang= and cookie values like constructor / __proto__', () => {
		for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			expect(resolveCookieLocale(evt(`http://x/?lang=${bad}`), cookieCfg)).toEqual({ code: 'en' });
			expect(resolveCookieLocale(evt('http://x/', bad), cookieCfg)).toEqual({ code: 'en' });
		}
	});

	it('does not treat /constructor/ as a locale prefix', () => {
		expect(resolvePathLocale({ url: new URL('http://x/constructor/about') } as RequestEvent, pathConfig)).toBe('en');
		expect(resolvePathLocale({ url: new URL('http://x/__proto__/about') } as RequestEvent, pathConfig)).toBe('en');
	});
});
