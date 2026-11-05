import type { Cookies, RequestEvent } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { normalizeConfig } from '../../src/lib/config.ts';
import { createI18nHandle } from '../../src/lib/hooks.ts';

// Core regression guard for per-request config scoping: kick off many
// interleaved requests across two tenants with overlapping locale codes
// but distinct dict content, and assert each request's event.locals.i18n
// has the right tenant's dict.

function makeCookies(): Cookies {
	const store = new Map<string, string>();
	return {
		get: (name: string) => store.get(name),
		set: (name: string, value: string) => {
			store.set(name, value);
		},
		getAll: () => [...store].map(([name, value]) => ({ name, value })),
		delete: (name: string) => store.delete(name),
		serialize: () => ''
	} as unknown as Cookies;
}

function makeEvent(url: string): RequestEvent {
	return {
		url: new URL(url),
		cookies: makeCookies(),
		request: new Request(url),
		locals: {},
		route: { id: '/' }
	} as unknown as RequestEvent;
}

// A deferred lets us interleave loaders so the cache races we're guarding
// against actually manifest (every request awaits its loader, then resumes
// later, then reads its event.locals.i18n).
function deferred<T>(): {
	promise: Promise<T>;
	resolve: (v: T) => void;
} {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

describe('multi-tenant concurrent request isolation', () => {
	it('50 interleaved requests across two configs each see their own dicts', async () => {
		// Two tenants, both have an 'en' locale but with different content.
		// If the dict cache leaks across tenants, requests will see the wrong title.
		const tenantA = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: async () => ({ default: { title: 'A-en' } }) },
				fr: { load: async () => ({ default: { title: 'A-fr' } }) }
			}
		});
		const tenantB = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: async () => ({ default: { title: 'B-en' } }) },
				de: { load: async () => ({ default: { title: 'B-de' } }) }
			}
		});

		const handle = createI18nHandle({
			resolveConfig: (event) =>
				event.url.host === 'a.example' ? tenantA : tenantB
		});

		const run = async (i: number) => {
			const isA = i % 2 === 0;
			const host = isA ? 'a.example' : 'b.example';
			const event = makeEvent(`http://${host}/about`);
			const expected = isA ? 'A-en' : 'B-en';
			await handle({
				event,
				resolve: async (_evt) => new Response('ok', { status: 200 })
			});
			return { event, expected };
		};

		// 50 interleaved requests
		const results = await Promise.all(
			Array.from({ length: 50 }, (_, i) => run(i))
		);

		for (const { event, expected } of results) {
			const i18n = (
				event.locals as unknown as {
					i18n: {
						locale: string;
						dictionaries: Record<string, { title: string }>;
					};
				}
			).i18n;
			expect(i18n.locale).toBe('en');
			expect(i18n.dictionaries.en?.title).toBe(expected);
		}
	});

	it('a slow tenant loader does not poison the other tenants cache', async () => {
		const slow = deferred<{ default: { title: string } }>();

		const slowTenant = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: { load: () => slow.promise } }
		});
		const fastTenant = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: async () => ({ default: { title: 'FAST' } }) }
			}
		});

		const handle = createI18nHandle({
			resolveConfig: (event) =>
				event.url.host === 'slow.example' ? slowTenant : fastTenant
		});

		const slowEvent = makeEvent('http://slow.example/about');
		const fastEvent = makeEvent('http://fast.example/about');

		// Kick off slow request first — it parks on its loader's promise.
		const slowPromise = handle({
			event: slowEvent,
			resolve: async () => new Response('ok', { status: 200 })
		});
		// Fast request resolves entirely while slow is parked.
		await handle({
			event: fastEvent,
			resolve: async () => new Response('ok', { status: 200 })
		});
		expect(
			(
				fastEvent.locals as unknown as {
					i18n: { dictionaries: Record<string, { title: string }> };
				}
			).i18n.dictionaries.en?.title
		).toBe('FAST');

		// Now release the slow loader and let the slow request finish.
		slow.resolve({ default: { title: 'SLOW' } });
		await slowPromise;
		expect(
			(
				slowEvent.locals as unknown as {
					i18n: { dictionaries: Record<string, { title: string }> };
				}
			).i18n.dictionaries.en?.title
		).toBe('SLOW');
	});
});
