import type { RequestEvent, Reroute } from '@sveltejs/kit';
import { getCurrentConfig, peekCurrentConfig } from './config.ts';
import { extractPathLocale } from './path-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

type MaybePromise<T> = T | Promise<T>;

export interface I18nRerouteOptions {
	/**
	 * Server-side per-request config resolver for multi-tenant servers. SvelteKit invokes
	 * `reroute` BEFORE `handle`, so the handle's AsyncLocalStorage scope isn't open yet — the
	 * reroute needs its own way to find the tenant.
	 *
	 * Only called on the server. In the browser the library uses the config the current page
	 * shipped (the tenant's `clientConfig`, or the `createI18n()` singleton), so the resolver may
	 * read server-side state such as a registry filled by the `init` server hook.
	 *
	 * Return `undefined` to fall back to the `createI18n()` singleton. May return a promise on
	 * SvelteKit ≥ 2.18 (async `reroute`); a synchronous resolver keeps the hook synchronous.
	 */
	resolveConfig?: (args: {
		url: URL;
	}) => MaybePromise<ResolvedI18nConfig | undefined>;
}

export function createI18nReroute(options: I18nRerouteOptions = {}): Reroute {
	const resolveConfig = options.resolveConfig;
	return ({ url }: { url: URL }) => {
		if (!resolveConfig) return reroutePath(url, getCurrentConfig());
		if (typeof window !== 'undefined') return reroutePath(url, peekCurrentConfig());
		const resolved = resolveConfig({ url });
		if (isPromise(resolved)) {
			return resolved.then((config) =>
				reroutePath(url, config ?? peekCurrentConfig())
			);
		}
		return reroutePath(url, resolved ?? peekCurrentConfig());
	};
}

function reroutePath(
	url: URL,
	config: ResolvedI18nConfig | undefined
): string | undefined {
	if (!config || config.mode !== 'path') return undefined;
	const { code, rest } = extractPathLocale(url.pathname, config);
	if (!code) return undefined;
	return rest;
}

function isPromise<T>(value: MaybePromise<T>): value is Promise<T> {
	return (
		!!value &&
		typeof (value as { then?: unknown }).then === 'function'
	);
}

export function getRequestLocale(event: RequestEvent): LocaleCode {
	return event.locals.i18n?.locale ?? getCurrentConfig().defaultLocale;
}
