import { bumpConfigVersion, trackConfigVersion } from './config-version.svelte.ts';
import { getServerConfig } from './ssr-store.ts';
import type {
	ClientI18nConfig,
	I18nConfig,
	LocaleCode,
	LocaleDefinition,
	LocalesMap,
	LocaleLoaderMap,
	ResolvedI18nConfig,
	ResolvedLocaleDefinition
} from './types.ts';
const DEFAULT_LOCALE_FALLBACK = 'en';

function inheritField<T>(
	code: LocaleCode,
	field: keyof LocaleDefinition,
	raw: Record<LocaleCode, LocaleDefinition>,
	visiting: Set<LocaleCode> = new Set()
): T | undefined {
	if (visiting.has(code)) return undefined;
	visiting.add(code);
	const def = raw[code];
	if (!def) return undefined;
	const own = def[field] as T | undefined;
	if (own !== undefined) return own;
	if (def.parent) return inheritField<T>(def.parent, field, raw, visiting);
	return undefined;
}

export function normalizeConfig<L extends LocalesMap>(
	config: I18nConfig<L>
): ResolvedI18nConfig {
	const defaultLocale =
		config.defaultLocale ?? DEFAULT_LOCALE_FALLBACK;

	if (!config.locales[defaultLocale]) {
		throw new Error(
			`[svelte-i18n] defaultLocale "${defaultLocale}" is not declared in locales.`
		);
	}

	const locales: Record<LocaleCode, ResolvedLocaleDefinition> = {};
	const loaders: LocaleLoaderMap = {};
	for (const code of Object.keys(config.locales)) {
		const def = config.locales[code];
		locales[code] = {
			code,
			label: def.label ?? inheritField<string>(code, 'label', config.locales),
			nativeLabel:
				def.nativeLabel ??
				inheritField<string>(code, 'nativeLabel', config.locales),
			rtl:
				def.rtl ??
				inheritField<boolean>(code, 'rtl', config.locales) ??
				false,
			parent: def.parent,
			domains:
				def.domains ??
				inheritField<string[]>(code, 'domains', config.locales) ??
				[]
		};
		if (def.load) loaders[code] = def.load;
	}

	const mode = config.mode ?? 'path';
	const defaultLocalePath = config.defaultLocalePath ?? 'redirect';

	return {
		mode,
		defaultLocale,
		defaultLocalePath,
		locales,
		codes: Object.keys(locales),
		loaders,
		strict: !!config.strict,
		cookieName: config.cookieName ?? 'locale',
		domainFallback: config.domainFallback ?? 'default',
		seo: config.seo ?? true,
		syncTabs: config.syncTabs ?? true,
		syncChannel: config.syncChannel ?? 'svelte-i18n',
		warnings: config.warnings ?? true
	};
}

/** Whether `code` is a configured locale. Own properties only: request input such as
 *  `?lang=constructor` or `/__proto__/` must not match `Object.prototype`. */
export function hasLocale(
	config: ResolvedI18nConfig,
	code: unknown
): code is LocaleCode {
	return typeof code === 'string' && Object.hasOwn(config.locales, code);
}

/** Whether `ancestor` is `code` itself or one of its `parent`s (not the default-locale fallback
 *  that `fallbackChain` appends). */
export function isInParentChain(
	code: LocaleCode,
	ancestor: LocaleCode,
	config: ResolvedI18nConfig
): boolean {
	const seen = new Set<LocaleCode>();
	let current: LocaleCode | undefined = code;
	while (current && !seen.has(current)) {
		if (current === ancestor) return true;
		seen.add(current);
		current = hasLocale(config, current) ? config.locales[current].parent : undefined;
	}
	return false;
}

export function fallbackChain(
	code: LocaleCode,
	config: ResolvedI18nConfig
): LocaleCode[] {
	const chain: LocaleCode[] = [];
	const seen = new Set<LocaleCode>();
	let current: LocaleCode | undefined = code;
	while (current && !seen.has(current)) {
		seen.add(current);
		chain.push(current);
		current = hasLocale(config, current) ? config.locales[current].parent : undefined;
	}
	if (!seen.has(config.defaultLocale)) {
		chain.push(config.defaultLocale);
	}
	return chain;
}

let current: ResolvedI18nConfig | undefined;

// The tenant config a multi-tenant page shipped in its data (client-side counterpart of the server's
// AsyncLocalStorage scope — see `setupI18n`). Kept identity-stable while the payload is unchanged so
// the per-config dictionary cache (a WeakMap keyed by the config object) survives navigations.
let clientTenant: ResolvedI18nConfig | undefined;
let clientTenantKey: string | undefined;

export function setCurrentConfig(config: ResolvedI18nConfig): void {
	current = config;
}

/** Adopt (or clear, with `undefined`) the tenant config shipped by a multi-tenant page. Client-side
 *  only — the server resolves per request via AsyncLocalStorage. */
export function setClientTenantConfig(config: ClientI18nConfig | undefined): void {
	if (!config) {
		if (!clientTenant) return;
		clientTenant = undefined;
		clientTenantKey = undefined;
		bumpConfigVersion();
		return;
	}
	const key = JSON.stringify(config);
	if (key === clientTenantKey) return;
	clientTenantKey = key;
	clientTenant = { ...config, loaders: {} };
	bumpConfigVersion();
}

export function getCurrentConfig(): ResolvedI18nConfig {
	trackConfigVersion();
	const scoped = getServerConfig();
	if (scoped) return scoped;
	if (clientTenant) return clientTenant;
	if (!current) {
		throw new Error(
			'[svelte-i18n] createI18n() must be called before using translation APIs.'
		);
	}
	return current;
}

export function peekCurrentConfig(): ResolvedI18nConfig | undefined {
	return getServerConfig() ?? clientTenant ?? current;
}

/** The raw module singleton (createI18n's config), ignoring any request/tenant scope. Lets the handle
 *  tell a tenant config apart from a resolver that fell back to the singleton. */
export function getSingletonConfig(): ResolvedI18nConfig | undefined {
	return current;
}
