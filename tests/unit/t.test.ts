import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setServerLocaleAccessor } from '../../src/lib/active-locale.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import {
	clearDictionaryCache,
	primeDictionary
} from '../../src/lib/dictionary.ts';
import { clearIcuCache } from '../../src/lib/icu.ts';
import { t } from '../../src/lib/t.svelte.ts';

// End-to-end tests through the public `t()` entry point. These drive the full
// stack: active-locale accessor → dictionary lookup → fallback chain → ICU
// formatting, with every cache reset between cases so flake from test order
// is impossible.

let currentLocale: string | undefined;

beforeEach(() => {
	clearDictionaryCache();
	clearIcuCache();
	vi.restoreAllMocks();
	currentLocale = undefined;
	// Inject a controllable locale source into the `active-locale` slot; the
	// production server slot uses ALS but for unit tests a plain getter is
	// simpler and exercises the same interface.
	setServerLocaleAccessor(() => currentLocale);
	setCurrentConfig(
		normalizeConfig({
			mode: 'path',
			defaultLocale: 'en',
			locales: {
				en: {},
				fr: {},
				'en-GB': { parent: 'en' },
				pt: {},
				'pt-BR': { parent: 'pt' }
			}
		})
	);
});

describe('t() end-to-end', () => {
	it('resolves plain string keys from the active locale', () => {
		primeDictionary('en', { nav: { home: 'Home' } });
		primeDictionary('fr', { nav: { home: 'Accueil' } });
		currentLocale = 'fr';
		expect(t('nav.home')).toBe('Accueil');
	});

	it('falls back through the variant chain', () => {
		primeDictionary('en', { common: { hello: 'Hello' } });
		primeDictionary('en-GB', {}); // partial — missing `common.hello`
		currentLocale = 'en-GB';
		// Not explicitly testing the warning here — covered in dictionary.test.ts.
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(t('common.hello')).toBe('Hello');
	});

	it('returns empty string for missing keys', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		primeDictionary('en', {});
		currentLocale = 'en';
		expect(t('nonexistent.key')).toBe('');
	});

	it('formats ICU plurals for an inherited message without falling back to en', () => {
		// pt-BR inherits `cart.items` from `pt`.
		primeDictionary('en', {
			cart: { items: '{count, plural, one {# item} other {# items}}' }
		});
		primeDictionary('pt', {
			cart: {
				items: '{count, plural, one {# item} other {# items}}'
			}
		});
		primeDictionary('pt-BR', {});
		currentLocale = 'pt-BR';
		// Suppress fallback warnings; not the assertion subject.
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(t('cart.items', { count: 1 })).toBe('1 item');
		expect(t('cart.items', { count: 5 })).toBe('5 items');
	});

	it('falls back to default locale when active is undefined', () => {
		// Simulates pre-hydration call paths where no locale source has fired.
		primeDictionary('en', { a: 'default' });
		currentLocale = undefined;
		expect(t('a')).toBe('default');
	});
});

describe('t() formatting locale', () => {
	it('formats a message inherited from a parent with the active locale (en-GB dates)', () => {
		primeDictionary('en', { when: '{d, date, medium}' });
		primeDictionary('en-GB', {});
		const d = new Date(Date.UTC(2026, 10, 5, 12));
		currentLocale = 'en';
		const en = t('when', { d });
		currentLocale = 'en-GB';
		const gb = t('when', { d });
		expect(gb).toBe(new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(d));
		expect(gb).not.toBe(en);
	});

	it("keeps the message's own rules on a cross-language fallback to the default", () => {
		// French plural rules put 0 in "one"; the English fallback text must use English rules.
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		primeDictionary('en', { items: '{count, plural, one {# item} other {# items}}' });
		primeDictionary('fr', {});
		currentLocale = 'fr';
		expect(t('items', { count: 0 })).toBe('0 items');
	});
});
