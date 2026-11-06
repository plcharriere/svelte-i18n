import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setClientLocaleAccessor } from '../../src/lib/active-locale.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearDictionaryCache, primeDictionary } from '../../src/lib/dictionary.ts';
import { clearIcuCache } from '../../src/lib/icu.ts';
import { t } from '../../src/lib/t.svelte.ts';
import { translator } from '../../src/lib/translator.ts';

beforeEach(() => {
	vi.restoreAllMocks();
	clearDictionaryCache();
	clearIcuCache();
	setCurrentConfig(
		normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: { en: {}, es: {}, 'es-MX': { parent: 'es' } }
		})
	);
});

describe('translator()', () => {
	it("translates in the data's locale from the data's dictionaries, not the shared cache", () => {
		// The browser during a client navigation: <I18n /> still holds the previous page (en).
		setClientLocaleAccessor(() => 'en');
		primeDictionary('en', { cart: { title: 'Previous page' } });

		const tr = translator({
			i18n: {
				locale: 'es-MX',
				dictionaries: {
					'es-MX': {},
					es: { cart: { title: 'Carrito', items: '{n, plural, one {# artículo} other {# artículos}}' } },
					en: { cart: { title: 'Cart', footer: 'Footer' } }
				}
			}
		});
		expect(tr('cart.title')).toBe('Carrito');
		expect(tr('cart.items', { n: 1200 })).toBe('1,200 artículos');
		expect(t('cart.title')).toBe('Previous page');

		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(tr('cart.footer')).toBe('Footer');
		expect(warn.mock.calls[0][0]).toContain('fallback-to-default');
		expect(tr('cart.missing')).toBe('');
		expect(warn.mock.calls[1][0]).toContain('missing-key');
	});

	it('throws a setup error when the data has no i18n', () => {
		expect(() => translator({})).toThrow(/root \+layout\.server\.ts/);
	});
});
