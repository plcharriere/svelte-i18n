import { AsyncLocalStorage } from 'node:async_hooks';
import type { Handle, RequestEvent } from '@sveltejs/kit';
import { setServerLocaleAccessor } from './active-locale.ts';
import { fallbackChain, getCurrentConfig, getSingletonConfig } from './config.ts';
import { getCachedDictionary, loadChain } from './dictionary.ts';
import { manifest as builtinManifest } from './manifest.ts';
import { extractPathLocale } from './path-locale.ts';
import { pruneDicts } from './prune.ts';
import { resolveActiveLocale } from './resolver.ts';
import {
	getServerLocale,
	runWithI18n,
	setStorage,
	type RequestI18nState
} from './ssr-store.ts';
import type {
	Dictionary,
	I18nPageData,
	LocaleCode,
	ResolvedI18nConfig
} from './types.ts';

setServerLocaleAccessor(getServerLocale);

const als = new AsyncLocalStorage<RequestI18nState>();
setStorage({
	run: (state, fn) => als.run(state, fn),
	getStore: () => als.getStore()
});

export type I18nLocals = Required<Omit<I18nPageData, 'seo' | 'clientConfig'>> &
	Pick<I18nPageData, 'clientConfig'>;

export interface I18nKeyManifest {
	routes: Record<string, string[]>;
}

export interface I18nHandleOptions {
	/** Per-route key manifest. Defaults to the one emitted by the Vite plugin
	 * (`svelteI18n()`). Provide explicitly to override or to supply your own. */
	keyManifest?: I18nKeyManifest;
	/**
	 * Per-request config resolver. When provided, the handle calls it for
	 * every request and runs the rest of the pipeline (locale resolution,
	 * loadChain, dict assembly, resolve()) inside an AsyncLocalStorage scope
	 * holding the returned config. Use this for multi-tenant servers serving
	 * different sites from one process. Return a config produced by
	 * `normalizeConfig()`. May be async.
	 *
	 * When omitted, the handle reads the module-level singleton (the config
	 * registered by the most recent `createI18n()` call).
	 */
	resolveConfig?: (
		event: RequestEvent
	) => ResolvedI18nConfig | Promise<ResolvedI18nConfig>;
}

export function createI18nHandle(options: I18nHandleOptions = {}): Handle {
	const manifest = options.keyManifest ?? builtinManifest;
	const resolveConfig = options.resolveConfig;
	return async ({ event, resolve }) => {
		const config = resolveConfig
			? await resolveConfig(event)
			: getCurrentConfig();
		const resolution = resolveActiveLocale(event, config);

		if (resolution.rejected) {
			return new Response('Not Found', { status: 404 });
		}

		if (config.mode === 'path' && config.defaultLocalePath !== 'allow') {
			const { code: urlCode, rest } = extractPathLocale(
				event.url.pathname,
				config
			);
			if (urlCode === config.defaultLocale) {
				if (config.defaultLocalePath === '404') {
					return new Response('Not Found', { status: 404 });
				}
				const target = new URL(event.url);
				target.pathname = rest;
				return new Response(null, {
					status: 301,
					headers: { Location: target.toString() }
				});
			}
		}

		if (config.mode === 'cookie' && resolution.persistCookie) {
			event.cookies.set(config.cookieName, resolution.persistCookie, {
				path: '/',
				maxAge: 60 * 60 * 24 * 365,
				sameSite: 'lax',
				httpOnly: false
			});
		}

		return runWithI18n(
			{
				locale: resolution.code,
				config: resolveConfig ? config : undefined
			},
			async () => {
				await loadChain(resolution.code, config);

				const rtl = config.locales[resolution.code]?.rtl ?? false;
				const chain = fallbackChain(resolution.code, config);
				const dictionaries: Record<LocaleCode, Dictionary> = {};
				for (const code of chain) {
					const dict = getCachedDictionary(code);
					if (dict) dictionaries[code] = dict;
				}

				const routeId = event.route?.id;
				const allowed =
					manifest && routeId ? manifest.routes[routeId] : undefined;
				const deliveredDicts = allowed
					? pruneDicts(chain, dictionaries, allowed)
					: dictionaries;

				event.locals.i18n = {
					locale: resolution.code,
					rtl,
					dictionaries: deliveredDicts
				};
				if (resolveConfig && config !== getSingletonConfig()) {
					// Multi-tenant: ship the serializable config so the CLIENT resolves against the
					// tenant too (t() fallback chain, setLocale, getLocales). Without it, the browser
					// would fall back to the process singleton — the app's own createI18n() config.
					// Skipped when the resolver just fell back to the singleton (an app page).
					const { loaders: _loaders, ...clientConfig } = config;
					event.locals.i18n.clientConfig = clientConfig;
				}

				const dir = rtl ? 'rtl' : 'ltr';
				return resolve(event, {
					transformPageChunk: ({ html, done }) => {
						if (!done) return html;
						let out = html
							.replace('%locale%', resolution.code)
							.replace('%dir%', dir);
						if (
							config.mode === 'path' &&
							resolution.code !== config.defaultLocale
						) {
							out = rewriteAnchors(out, resolution.code, config);
						}
						return out;
					}
				});
			}
		);
	};
}

/**
 * Run `fn` inside an AsyncLocalStorage scope holding `config` (and the
 * config's default locale). Useful for non-handle SSR work — background
 * jobs, scheduled renders, test harnesses — that needs translation APIs
 * bound to a specific tenant config.
 */
export function runWithConfig<T>(
	config: ResolvedI18nConfig,
	fn: () => T
): T {
	return runWithI18n({ locale: config.defaultLocale, config }, fn);
}

const HREF_RE = /\shref=(["'])(\/[^"']*)\1/g;

function rewriteAnchors(
	html: string,
	code: LocaleCode,
	config: ResolvedI18nConfig
): string {
	const prefix = `/${code}`;
	return html.replace(HREF_RE, (match, quote: string, href: string) => {
		if (href.startsWith('//')) return match;
		const { code: existing } = extractPathLocale(href, config);
		if (existing) return match;
		const path = href === '/' ? '/' : href;
		return ` href=${quote}${prefix}${path}${quote}`;
	});
}
