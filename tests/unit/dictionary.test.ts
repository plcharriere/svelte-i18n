import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import {
	clearDictionaryCache,
	getCachedDictionary,
	primeDictionary,
	resolveMessage
} from '../../src/lib/dictionary.ts';

const config = normalizeConfig({
	mode: 'path',
	defaultLocale: 'en',
	locales: {
		en: {},
		'en-GB': { parent: 'en' },
		pt: {},
		'pt-BR': { parent: 'pt' },
		fr: {}
	}
});

beforeEach(() => {
	setCurrentConfig(config);
	clearDictionaryCache();
	vi.restoreAllMocks();
});

describe('resolveMessage', () => {
	it('finds keys in the active locale dict', () => {
		primeDictionary('en', { common: { hello: 'Hello' } });
		expect(resolveMessage('common.hello', 'en', config)?.message).toBe('Hello');
	});

	it('falls back through parent to default', () => {
		primeDictionary('en', { common: { hello: 'Hello', colour: 'Color' } });
		primeDictionary('en-GB', { common: { colour: 'Colour' } });
		const hello = resolveMessage('common.hello', 'en-GB', config);
		expect(hello?.message).toBe('Hello');
		expect(hello?.locale).toBe('en');
		const colour = resolveMessage('common.colour', 'en-GB', config);
		expect(colour?.message).toBe('Colour');
		expect(colour?.locale).toBe('en-GB');
	});

	it('falls back through pt -> en for pt-BR variant', () => {
		primeDictionary('en', { shared: 'en-shared' });
		primeDictionary('pt', { shared: 'pt-shared' });
		primeDictionary('pt-BR', {});
		const res = resolveMessage('shared', 'pt-BR', config);
		expect(res?.message).toBe('pt-shared');
		expect(res?.locale).toBe('pt');
	});

	it('returns undefined for a key missing from every locale in the chain', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		primeDictionary('en', {});
		expect(resolveMessage('missing.key', 'en', config)).toBeUndefined();
	});

	it('dedupes the missing-key warning across calls', () => {
		const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		primeDictionary('en', {});
		resolveMessage('missing.key', 'en', config);
		resolveMessage('missing.key', 'en', config);
		resolveMessage('missing.key', 'en', config);
		const missingCalls = spy.mock.calls.filter((c) =>
			(c[0] as string).includes('missing-key')
		);
		expect(missingCalls).toHaveLength(1);
	});

	it('dedupes fallback-to-default warnings across calls', () => {
		const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		primeDictionary('en', { only: 'from-en' });
		primeDictionary('fr', {});
		resolveMessage('only', 'fr', config);
		resolveMessage('only', 'fr', config);
		const fallbackCalls = spy.mock.calls.filter((c) =>
			(c[0] as string).includes('fallback-to-default')
		);
		expect(fallbackCalls).toHaveLength(1);
	});

	it('warns separately per (locale, key) combination', () => {
		const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		primeDictionary('en', {});
		resolveMessage('a', 'en', config);
		resolveMessage('b', 'en', config);
		const calls = spy.mock.calls.filter((c) =>
			(c[0] as string).includes('missing-key')
		);
		expect(calls).toHaveLength(2);
	});
});

describe('primeDictionary / getCachedDictionary', () => {
	beforeEach(() => clearDictionaryCache());

	it('stores and retrieves a dictionary', () => {
		const dict = { hello: 'Hello' };
		primeDictionary('en', dict);
		expect(getCachedDictionary('en')).toBe(dict);
	});

	it('returns undefined for an un-primed locale', () => {
		expect(getCachedDictionary('fr')).toBeUndefined();
	});

	it('replaces the cached dictionary on re-prime with a different object', () => {
		const a = { hello: 'Hello' };
		const b = { hello: 'Hi' };
		primeDictionary('en', a);
		primeDictionary('en', b);
		expect(getCachedDictionary('en')).toBe(b);
	});

	it('the identity guard skips re-priming with the same object', () => {
		const dict = { hello: 'Hello' };
		primeDictionary('en', dict);
		// Re-prime with the same reference is a no-op (the cache identity check).
		// Verify the cached value is still the original reference.
		primeDictionary('en', dict);
		expect(getCachedDictionary('en')).toBe(dict);
	});

	it('flat-cache is rebuilt after a re-prime (resolve picks up new values)', () => {
		primeDictionary('en', { greeting: 'Hello' });
		expect(resolveMessage('greeting', 'en', config)?.message).toBe('Hello');
		primeDictionary('en', { greeting: 'Howdy' });
		expect(resolveMessage('greeting', 'en', config)?.message).toBe('Howdy');
	});

	it('flat-cache flatten handles deeply nested dictionaries', () => {
		primeDictionary('en', {
			a: { b: { c: { d: { e: 'leaf' } } } }
		});
		expect(resolveMessage('a.b.c.d.e', 'en', config)?.message).toBe('leaf');
	});
});

describe('resolveMessage diagnostics', () => {
	it('does not report a parent inheritance as fallback-to-default (en-GB -> en)', () => {
		const strict = normalizeConfig({
			mode: 'path',
			strict: true,
			defaultLocale: 'en',
			locales: { en: {}, 'en-GB': { parent: 'en' }, fr: {} }
		});
		setCurrentConfig(strict);
		primeDictionary('en', { a: 'A' });
		primeDictionary('en-GB', {});
		primeDictionary('fr', {});
		expect(resolveMessage('a', 'en-GB', strict)?.message).toBe('A');
		// A real cross-language fallback still reports.
		expect(() => resolveMessage('a', 'fr', strict)).toThrow(/fallback-to-default/);
	});

	it('keeps throwing in strict mode on every lookup, not just the first', () => {
		const strict = normalizeConfig({ mode: 'path', strict: true, defaultLocale: 'en', locales: { en: {} } });
		setCurrentConfig(strict);
		primeDictionary('en', {});
		expect(() => resolveMessage('nope', 'en', strict)).toThrow(/missing-key/);
		expect(() => resolveMessage('nope', 'en', strict)).toThrow(/missing-key/);
	});
});

describe('resolveMessage — lookup and bounded diagnostics', () => {
	it('caps missing-key reports: one notice past 1,000 distinct keys, then silence', () => {
		const cfg = normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: {} } });
		setCurrentConfig(cfg);
		primeDictionary('en', {});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		for (let i = 0; i < 1500; i++) resolveMessage(`errors.code${i}`, 'en', cfg);
		expect(warn).toHaveBeenCalledTimes(1001);
		expect(String(warn.mock.calls[1000][0])).toMatch(/further "missing-key" warnings are suppressed/);
	});

	it('resolves per key along the chain, preferring the variant, and sees re-primed dictionaries', () => {
		primeDictionary('en', { a: { b: 'en-b', c: 'en-c' } });
		primeDictionary('en-GB', { a: { b: 'gb-b' } });
		expect(resolveMessage('a.b', 'en-GB', config)?.message).toBe('gb-b');
		expect(resolveMessage('a.c', 'en-GB', config)?.message).toBe('en-c');
		primeDictionary('en-GB', { a: { c: 'gb-c' } });
		expect(resolveMessage('a.c', 'en-GB', config)?.message).toBe('gb-c');
		expect(resolveMessage('a.b', 'en-GB', config)?.message).toBe('en-b');
	});

	it('ignores inherited Object.prototype members and non-string leaves', () => {
		primeDictionary('en', { a: { b: 'x' } });
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(resolveMessage('a.constructor', 'en', config)).toBeUndefined();
		expect(resolveMessage('a', 'en', config)).toBeUndefined();
		expect(resolveMessage('toString', 'en', config)).toBeUndefined();
	});

	it('formats with the active locale only when the message is in the same language', () => {
		const cfg = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			// fr's parent is en: a fallback order across languages, not a variant.
			locales: { en: {}, 'en-GB': { parent: 'en' }, fr: { parent: 'en' } }
		});
		setCurrentConfig(cfg);
		primeDictionary('en', { x: 'X' });
		primeDictionary('en-GB', {});
		primeDictionary('fr', {});
		expect(resolveMessage('x', 'en-GB', cfg)?.formatLocale).toBe('en-GB');
		expect(resolveMessage('x', 'fr', cfg)?.formatLocale).toBe('en');
	});
});
