import type { RequestEvent, Reroute } from '@sveltejs/kit';
import { getCurrentConfig } from './config.ts';
import { extractPathLocale } from './path-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

export interface I18nRerouteOptions {
	/**
	 * Per-request config resolver. SvelteKit invokes `reroute` BEFORE
	 * `handle`, so the AsyncLocalStorage scope isn't open yet — multi-tenant
	 * users must pass an explicit resolver here. Synchronous because
	 * SvelteKit's reroute hook is synchronous.
	 *
	 * Typical shape: cache normalized configs in a `Map` keyed by host and
	 * return `map.get(url.host) ?? fallback`.
	 *
	 * When omitted, falls back to the module-level singleton.
	 */
	resolveConfig?: (args: { url: URL }) => ResolvedI18nConfig;
}

export function createI18nReroute(options: I18nRerouteOptions = {}): Reroute {
	const resolveConfig = options.resolveConfig;
	return ({ url }: { url: URL }) => {
		const config = resolveConfig ? resolveConfig({ url }) : getCurrentConfig();
		if (config.mode !== 'path') return undefined;
		const { code, rest } = extractPathLocale(url.pathname, config);
		if (!code) return undefined;
		return rest;
	};
}

export function getRequestLocale(event: RequestEvent): LocaleCode {
	return event.locals.i18n?.locale ?? getCurrentConfig().defaultLocale;
}
