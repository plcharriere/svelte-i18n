import { refreshAll } from '$app/navigation';
import { bumpTranslationRevision } from './t.svelte.ts';

/**
 * Dev only: the Vite plugin reports a changed locale file, or a route whose keys changed. Either
 * way the server has the new dictionaries, so refetch the page data that carries them, then
 * re-render the translations. No page reload, so component state is kept.
 */
export function listenForDevReloads(): void {
	if (!import.meta.hot) return;
	const refresh = () => refreshAll().then(bumpTranslationRevision);
	import.meta.hot.on('svelte-i18n:locale-changed', refresh);
	import.meta.hot.on('svelte-i18n:manifest-changed', refresh);
}
