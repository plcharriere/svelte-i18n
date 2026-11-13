import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	refreshAll: vi.fn(async () => {})
}));

import { createI18n } from '../../src/lib/create.ts';
import { clearDictionaryCache } from '../../src/lib/dictionary.ts';
import { page } from '../stubs/app-state.svelte.ts';
import Navigation from '../fixtures/Navigation.svelte';

// Runs in the `dom` project (Svelte's default scheduling) and in `dom-async`, compiled with
// `experimental.async`, where a new page renders before <I18n />'s effects run.

// Each route ships only its own keys, as with the Vite plugin's per-route scoping.
const LOGIN = {
	route: 'login',
	i18n: { locale: 'fr', dictionaries: { fr: { nav: { home: 'Accueil' }, auth: { title: 'Connexion' } }, en: {} } }
};
const HOME = {
	route: 'home',
	i18n: {
		locale: 'fr',
		dictionaries: { fr: { nav: { home: 'Accueil' }, home: { title: 'Note', demos: 'Démos' } }, en: {} }
	}
};
const HOME_EN = {
	route: 'home',
	i18n: {
		locale: 'en',
		dictionaries: { en: { nav: { home: 'Home' }, home: { title: 'Note', demos: 'Demos' } } }
	}
};

async function settle() {
	flushSync();
	await tick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
}

const text = (id: string) => document.getElementById(id)?.textContent;

let app: ReturnType<typeof mount>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
	clearDictionaryCache();
	createI18n({ mode: 'path', defaultLocale: 'en', locales: { en: {}, fr: {} } });
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	page.data = LOGIN;
	document.body.innerHTML = '';
	app = mount(Navigation, { target: document.body });
	await settle();
});

afterEach(() => {
	unmount(app);
	warn.mockRestore();
});

describe('client navigation to a page whose keys the previous page lacked', () => {
	it('renders the new page with its own dictionaries', async () => {
		expect(text('login-title')).toBe('Connexion');
		page.data = HOME;
		await settle();
		expect(text('home-title')).toBe('Note');
		expect(text('home-demos')).toBe('Démos');
		expect(text('nav')).toBe('Accueil');
	});

	it('never reports the new keys as missing on the way', async () => {
		page.data = HOME;
		await settle();
		expect(warn).not.toHaveBeenCalled();
	});

	it('follows a navigation to another locale in the same update', async () => {
		page.data = HOME_EN;
		await settle();
		expect(text('home-demos')).toBe('Demos');
		expect(text('nav')).toBe('Home');
		expect(document.documentElement.lang).toBe('en');
	});
});
