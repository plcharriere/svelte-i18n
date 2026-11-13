import { getActiveLocale, getClientPageData, isClientLocalePending } from './active-locale.ts';
import { getCurrentConfig } from './config.ts';
import { resolveMessage, resolveMessageIn } from './dictionary.ts';
import { formatMessage } from './icu.ts';

let revision = $state(0);

export function bumpTranslationRevision(): void {
	revision++;
}

export function t(
	key: string,
	params?: Record<string, unknown>
): string {
	revision;
	const config = getCurrentConfig();
	// In the browser: the rendered page's own locale and dictionaries (see client.svelte.ts).
	const page = getClientPageData();
	if (page?.dictionaries) {
		const resolved = resolveMessageIn(page.dictionaries, key, page.locale, config);
		return resolved ? formatMessage(resolved.formatLocale, resolved.message, params, { key }) : '';
	}
	const active = getActiveLocale();
	// A t() rendered before <I18n /> (e.g. in a <svelte:head> above it) runs against an empty
	// client cache. It re-runs once <I18n /> sets the locale, so don't report keys as missing (or
	// throw, in strict mode) in the meantime.
	const quiet = active === undefined && isClientLocalePending();
	const locale = active ?? config.defaultLocale;
	const resolved = resolveMessage(key, locale, config, quiet);
	if (!resolved) return '';
	return formatMessage(resolved.formatLocale, resolved.message, params, { key });
}
