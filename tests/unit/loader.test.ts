import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import {
	clearDictionaryCache,
	getCachedDictionary,
	loadChain,
	loadDictionary
} from '../../src/lib/dictionary.ts';

// Test the async loader path: lazy load via `config.loaders`, cache, in-flight
// dedup, and chain-loading for fallback.

beforeEach(() => {
	clearDictionaryCache();
	vi.restoreAllMocks();
});

describe('loadDictionary', () => {
	it('calls the registered loader and caches the result', async () => {
		const loader = vi.fn(async () => ({ default: { a: 'A' } }));
		const config = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: { load: loader } }
		});
		const first = await loadDictionary('en', config);
		expect(first).toEqual({ a: 'A' });
		expect(loader).toHaveBeenCalledTimes(1);

		const second = await loadDictionary('en', config);
		expect(second).toEqual({ a: 'A' });
		// Cache hit — loader not called twice.
		expect(loader).toHaveBeenCalledTimes(1);
	});

	it('dedupes concurrent in-flight loads', async () => {
		let resolve: (v: unknown) => void = () => {};
		const loader = vi.fn(
			() =>
				new Promise((r) => {
					resolve = r;
				})
		);
		const config = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: { load: loader } }
		});
		const p1 = loadDictionary('en', config);
		const p2 = loadDictionary('en', config);
		resolve({ default: { a: 'A' } });
		await Promise.all([p1, p2]);
		// Both callers share the single in-flight promise — loader invoked once.
		expect(loader).toHaveBeenCalledTimes(1);
	});

	it('treats a locale without a loader as empty: a root locale warns once, a variant never', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const config = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: {}, 'en-GB': { parent: 'en' } } // no loaders
		});
		expect(await loadDictionary('en', config)).toEqual({});
		expect(await loadDictionary('en', config)).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toMatch(/missing-loader/);
		expect(await loadDictionary('en-GB', config)).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('in strict mode, keeps rejecting a root locale without a loader', async () => {
		const config = normalizeConfig({ mode: 'path', strict: true, defaultLocale: 'en', locales: { en: {} } });
		setCurrentConfig(config);
		await expect(loadDictionary('en', config)).rejects.toThrow(/missing-loader/);
		await expect(loadDictionary('en', config)).rejects.toThrow(/missing-loader/);
	});

	it('unwraps module.default or uses the module directly', async () => {
		const configA = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: async () => ({ default: { wrapped: 'yes' } }) }
			}
		});
		expect(await loadDictionary('en', configA)).toEqual({ wrapped: 'yes' });

		clearDictionaryCache();

		const configB = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: async () => ({ bare: 'yes' }) }
			}
		});
		expect(await loadDictionary('en', configB)).toEqual({ bare: 'yes' });
	});
});

describe('loadDictionary — error paths', () => {
	it('propagates loader rejections and clears the in-flight slot', async () => {
		const failingLoader = vi.fn(async () => {
			throw new Error('network down');
		});
		const config = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: { load: failingLoader } }
		});
		await expect(loadDictionary('en', config)).rejects.toThrow('network down');
		// In-flight slot must be cleared (verified by re-attempting):
		const recoveryLoader = vi.fn(async () => ({ default: { ok: 'yes' } }));
		const config2 = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: { load: recoveryLoader } }
		});
		await expect(loadDictionary('en', config2)).resolves.toEqual({ ok: 'yes' });
		expect(recoveryLoader).toHaveBeenCalledTimes(1);
	});
});

// With the plugin's `localeAssets`, a locale module holds a function that reads its texts.
describe('loadDictionary — texts in a static asset', () => {
	const withReader = (read: () => Promise<unknown>) => {
		const load = vi.fn(async () => ({ default: read }));
		const config = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: { load: load as never } }
		});
		return { config, load };
	};

	it('reads them once, then keeps them', async () => {
		const read = vi.fn(async () => ({ a: 'A' }));
		const { config } = withReader(read);
		expect(await loadDictionary('en', config)).toEqual({ a: 'A' });
		expect(getCachedDictionary('en')).toEqual({ a: 'A' });
		await loadDictionary('en', config);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("doesn't make a request wait for another one's read, which may never end", async () => {
		// Cloudflare drops the I/O of a request that ends: what it was reading never arrives.
		const read = vi
			.fn<() => Promise<unknown>>()
			.mockImplementationOnce(() => new Promise(() => {}))
			.mockImplementation(async () => ({ a: 'A' }));
		const { config } = withReader(read);
		void loadDictionary('en', config);
		expect(await loadDictionary('en', config)).toEqual({ a: 'A' });
		expect(await loadDictionary('en', config)).toEqual({ a: 'A' });
		expect(read).toHaveBeenCalledTimes(2);
	});

	it('gives concurrent requests the same object, whichever read ends first', async () => {
		const ends: Array<(texts: unknown) => void> = [];
		const { config, load } = withReader(() => new Promise((end) => ends.push(end)));
		const both = Promise.all([loadDictionary('en', config), loadDictionary('en', config)]);
		await vi.waitFor(() => expect(ends).toHaveLength(2));
		ends[1]({ a: 'A' });
		ends[0]({ a: 'A' });
		const [first, second] = await both;
		expect(first).toBe(second);
		expect(getCachedDictionary('en')).toBe(first);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it('tries again after a failed read', async () => {
		const read = vi
			.fn<() => Promise<unknown>>()
			.mockRejectedValueOnce(new Error('asset unavailable'))
			.mockResolvedValue({ a: 'A' });
		const { config } = withReader(read);
		await expect(loadDictionary('en', config)).rejects.toThrow('asset unavailable');
		expect(getCachedDictionary('en')).toBeUndefined();
		expect(await loadDictionary('en', config)).toEqual({ a: 'A' });
	});
});

describe('loadChain', () => {
	it('loads every locale in the fallback chain in parallel', async () => {
		const loaders = {
			en: vi.fn(async () => ({ default: { shared: 'en' } })),
			pt: vi.fn(async () => ({ default: { shared: 'pt' } })),
			'pt-BR': vi.fn(async () => ({ default: {} }))
		};
		const config = normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: { load: loaders.en },
				pt: { load: loaders.pt },
				'pt-BR': { parent: 'pt', load: loaders['pt-BR'] }
			}
		});
		await loadChain('pt-BR', config);
		expect(loaders['pt-BR']).toHaveBeenCalledTimes(1);
		expect(loaders.pt).toHaveBeenCalledTimes(1);
		expect(loaders.en).toHaveBeenCalledTimes(1);
		expect(getCachedDictionary('pt-BR')).toEqual({});
		expect(getCachedDictionary('pt')).toEqual({ shared: 'pt' });
		expect(getCachedDictionary('en')).toEqual({ shared: 'en' });
	});
});

describe('loadChain / loadDictionary without a config argument', () => {
	it('use the createI18n() config', async () => {
		const load = vi.fn(async () => ({ default: { a: 'A' } }));
		setCurrentConfig(normalizeConfig({ mode: 'path', defaultLocale: 'en', locales: { en: { load } } }));
		await loadChain('en');
		expect(load).toHaveBeenCalledTimes(1);
		expect(await loadDictionary('en')).toEqual({ a: 'A' });
	});
});
