import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { setClientLocaleAccessor, setClientPageAccessor } from '../../src/lib/active-locale.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearDictionaryCache } from '../../src/lib/dictionary.ts';
import { t } from '../../src/lib/t.svelte.ts';
import { setTestLocale } from '../../src/lib/testing.ts';
import RichCounter from '../fixtures/RichCounter.svelte';

const texts = (items: string) => async () => ({ default: { items, other: '' } });

beforeEach(() => {
	clearDictionaryCache();
	setCurrentConfig(
		normalizeConfig({
			defaultLocale: 'en',
			locales: { en: { load: texts('{count} items') }, fr: { load: texts('{count} articles') } }
		})
	);
});
afterEach(() => setTestLocale());

it('sets the locale of a component without a page, and changes it in place', async () => {
	await setTestLocale('fr');
	const app = mount(RichCounter, { target: document.body });
	flushSync();
	const shown = () => document.querySelector('p')!.textContent;
	expect(shown()).toBe('1 articles');
	await setTestLocale('en');
	flushSync();
	expect(shown()).toBe('1 items');
	// Loaded already: no need to wait.
	void setTestLocale('fr');
	flushSync();
	expect(shown()).toBe('1 articles');
	await unmount(app);
});

it("wins over the page's data until it's called without a locale", async () => {
	const page = { locale: 'en', dictionaries: { en: { items: 'page' } } };
	setClientPageAccessor(() => page);
	setClientLocaleAccessor(() => page.locale);
	expect(t('items')).toBe('page');
	await setTestLocale('fr');
	expect(t('items', { count: 2 })).toBe('2 articles');
	await setTestLocale();
	expect(t('items')).toBe('page');
	setClientPageAccessor(() => undefined);
	setClientLocaleAccessor(() => undefined);
});

it('refuses a locale the app does not have', async () => {
	await expect(setTestLocale('de')).rejects.toThrow('no locale "de" in your config (en, fr)');
});
