import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { announceHeldTexts, HELD_HEADER } from '../../src/lib/shared-texts.ts';
import { translator } from '../../src/lib/translator.ts';

const fetchBefore = window.fetch;
const sent = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'));

beforeEach(() => {
	setCurrentConfig(normalizeConfig({ mode: 'cookie', defaultLocale: 'en', locales: { en: {}, fr: {} } }));
	sent.mockClear();
	window.fetch = sent;
	announceHeldTexts();
});
afterEach(() => {
	window.fetch = fetchBefore;
});

const heldIn = (call: number) => new Headers(sent.mock.calls[call][1]?.headers).get(HELD_HEADER);

it("keeps the layouts' texts, says so for the next pages, and reads them there", async () => {
	const data = 'http://localhost/about/__data.json?x-sveltekit-invalidated=1';
	await window.fetch(data, {});
	expect(sent.mock.calls[0]).toEqual([data, {}]); // nothing yet: the request is left as it is

	const first = translator({
		i18n: { locale: 'fr', dictionaries: { fr: { home: 'Accueil' } }, shared: [{ id: 'a1', dictionaries: { fr: { nav: 'Menu' } } }] }
	});
	expect([first('home'), first('nav')]).toEqual(['Accueil', 'Menu']);

	await window.fetch(data, { headers: { accept: 'x' } });
	expect(heldIn(1)).toBe('a1');
	expect(new Headers(sent.mock.calls[1][1]?.headers).get('accept')).toBe('x');
	const next = translator({ i18n: { locale: 'fr', dictionaries: { fr: { about: 'À propos' } }, shared: [{ id: 'a1' }] } });
	expect([next('about'), next('nav')]).toEqual(['À propos', 'Menu']);
});

it("doesn't call a key missing when a part of the page's texts is", () => {
	setCurrentConfig(normalizeConfig({ strict: true, locales: { en: {} } }));
	const page = (id: string) => translator({ i18n: { locale: 'en', dictionaries: { en: { home: 'Home' } }, shared: [{ id }] } });
	expect([page('unknown')('home'), page('unknown')('nav')]).toEqual(['Home', '']);
	expect(() => translator({ i18n: { locale: 'en', dictionaries: {} } })('nav')).toThrow('missing-key');
});

it("leaves the app's other requests alone", async () => {
	translator({ i18n: { locale: 'fr', shared: [{ id: 'b2', dictionaries: {} }] } })('x');
	const requests = ['/api/__data', 'https://other.test/about/__data.json', new URL('http://localhost/x.json'), new Request('http://localhost/__data.json')];
	for (const [i, request] of requests.entries()) {
		await window.fetch(request, { method: 'POST' });
		expect(sent.mock.calls[i]).toEqual([request, { method: 'POST' }]);
	}
	await window.fetch('/__data.json');
	expect(heldIn(requests.length)).toContain('b2');
});
