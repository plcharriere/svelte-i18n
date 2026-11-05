import { getActiveLocale, isClientLocalePending } from './active-locale.ts';
import { getCurrentConfig, isInParentChain } from './config.ts';
import { resolveMessage } from './dictionary.ts';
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
	const active = getActiveLocale();
	// A t() rendered before <I18n /> (e.g. in a <svelte:head> above it) runs against an empty
	// client cache. It re-runs once <I18n /> sets the locale, so don't report keys as missing (or
	// throw, in strict mode) in the meantime.
	const quiet = active === undefined && isClientLocalePending();
	const locale = active ?? config.defaultLocale;
	const resolved = resolveMessage(key, locale, config, quiet);
	if (!resolved) return '';
	// Plural, number and date rules follow the active locale when the message is inherited from a
	// parent (`en-GB` showing `en`'s date message formats en-GB dates). A cross-language fallback
	// to the default locale keeps the message's own language rules.
	const formatLocale = isInParentChain(locale, resolved.locale, config)
		? locale
		: resolved.locale;
	return formatMessage(formatLocale, resolved.message, params, { key });
}
