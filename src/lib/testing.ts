import { overrideLocale } from './active-locale.ts';
import { getCurrentConfig, hasLocale } from './config.ts';
import { loadChain } from './dictionary.ts';
import { bumpTranslationRevision } from './t.svelte.ts';
import type { LocaleCode } from './types.ts';

/**
 * In tests, use a locale, on the server and in components alike, until the next call. It loads the
 * texts your `createI18n()` gives for it, so import that file first:
 *
 *   import './src/i18n';
 *   import { setTestLocale } from '@plcharriere/svelte-i18n/testing';
 *
 *   beforeAll(() => setTestLocale('fr'));
 *
 * Once a locale's texts are loaded, going back to it applies at once, without awaiting. Without a
 * locale, the page or the request decides again.
 */
export async function setTestLocale(code?: LocaleCode): Promise<void> {
	const config = getCurrentConfig();
	if (code !== undefined && !hasLocale(config, code)) {
		const known = Object.keys(config.locales).join(', ');
		throw new Error(`[svelte-i18n] setTestLocale(): no locale "${code}" in your config (${known}).`);
	}
	overrideLocale(code);
	bumpTranslationRevision();
	if (code === undefined) return;
	await loadChain(code, config);
	bumpTranslationRevision();
}
