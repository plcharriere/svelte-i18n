import { invalidateAll } from '$app/navigation';
import { hasLocale, peekCurrentConfig } from './config.ts';
import { primeDictionary } from './dictionary.ts';
import { bumpTranslationRevision } from './t.svelte.ts';
import type { Dictionary, LocaleCode } from './types.ts';

/** Dev only: apply the Vite plugin's live-reload events (see plugin.ts). */
export function listenForDevReloads(): void {
	if (!import.meta.hot) return;
	import.meta.hot.on('svelte-i18n:locale-changed', (payload: unknown) => {
		const { code, dict } = (payload ?? {}) as { code?: LocaleCode; dict?: Dictionary };
		if (!code || !dict) return;
		const config = peekCurrentConfig();
		if (!config || !hasLocale(config, code)) {
			// Not a locale file (a helper under the locales dir that locale files import): the
			// server dropped its dictionary cache, so refetch page data and re-render.
			invalidateAll().then(bumpTranslationRevision);
			return;
		}
		primeDictionary(code, dict);
		bumpTranslationRevision();
	});
	// A component started (or stopped) using a key: the route's pruned dictionaries changed.
	import.meta.hot.on('svelte-i18n:manifest-changed', () => {
		invalidateAll().then(bumpTranslationRevision);
	});
}
