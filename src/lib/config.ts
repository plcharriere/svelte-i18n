// SvelteKit's `paths.base` is what `resolve('/')` returns, less the slash (`/app/` → `/app`). Read
// once, at import: resolve() returns relative paths only while rendering a request, and SvelteKit
// loads modules outside any request.
import { resolve } from '$app/paths';
import { intlLocale } from './intl-locale.ts';
import type {
	CookieOptions,
	I18nConfig,
	LocaleCode,
	LocaleDefinition,
	LocalesMap,
	LocaleLoaderMap,
	ResolvedI18nConfig,
	ResolvedLocaleDefinition
} from './types.ts';
const DEFAULT_LOCALE_FALLBACK = 'en';
const APP_ROOT: string = resolve('/');
const APP_BASE = APP_ROOT.startsWith('/') ? APP_ROOT.slice(0, -1) : '';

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

	const mode = config.mode ?? 'path';

	if (!Object.hasOwn(config.locales, defaultLocale)) {
		throw new Error(
			`[svelte-i18n] defaultLocale "${defaultLocale}" is not declared in locales.`
		);
	}

	const locales: Record<LocaleCode, ResolvedLocaleDefinition> = {};
	const loaders: LocaleLoaderMap = {};
	for (const code of Object.keys(config.locales)) {
		const def = config.locales[code];
		// A typo here would otherwise only show as fallback text and a missing-loader warning.
		if (def.parent !== undefined && !Object.hasOwn(config.locales, def.parent)) {
			throw new Error(
				`[svelte-i18n] Locale "${code}" has parent "${def.parent}", which is not declared in locales.`
			);
		}
		const tag = intlLocale(code);
		if (tag?.toLowerCase() !== code.toLowerCase()) {
			const message =
				`[svelte-i18n] invalid-locale-code: "${code}" is not a BCP 47 language tag; ` +
				(tag
					? `plural, number and date rules use "${tag}".`
					: `formatting uses the runtime's default locale.`);
			if (config.strict) {
				throw new Error(message);
			}
			if (config.warnings !== false && typeof console !== 'undefined') {
				console.warn(message);
			}
		}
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
			domains: (
				def.domains ??
				inheritField<string[]>(code, 'domains', config.locales) ??
				[]
			).map((domain) => (mode === 'domain' ? checkDomain(domain, code) : domain))
		};
		if (def.load) loaders[code] = def.load;
	}

	const seo = typeof config.seo === 'object' ? config.seo : {};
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
		cookieOptions: checkCookieOptions(config.cookieOptions),
		domainFallback: config.domainFallback ?? 'default',
		seo: config.seo !== false,
		seoOrigin: seo.origin === undefined ? undefined : checkOrigin(seo.origin),
		seoKeepParams: seo.keepParams ?? [],
		timeZone: config.timeZone === undefined ? undefined : checkTimeZone(config.timeZone),
		detectLocale: config.detectLocale ?? false,
		syncTabs: config.syncTabs ?? true,
		syncChannel: config.syncChannel ?? 'svelte-i18n',
		warnings: config.warnings ?? true,
		base: APP_BASE
	};
}

/** A configured domain as a request's `URL.host` has it: lowercase, in punycode, and without a
 *  default port. Anything but a host (`https://example.fr`, `example.fr/`) would never match one. */
function checkDomain(domain: string, code: LocaleCode): string {
	const url = !/[/\\?#@*\s]/.test(domain) && URL.canParse(`http://${domain}`) && new URL(`http://${domain}`);
	if (!url) {
		throw new Error(
			`[svelte-i18n] Locale "${code}" has domain "${domain}". A domain is a host, with its port if ` +
				`it isn't the default one: "example.com", "localhost:5173".`
		);
	}
	return url.host.replace(/:443$/, '');
}

function checkCookieOptions(options: CookieOptions = {}): ResolvedI18nConfig['cookieOptions'] {
	const { path = '/', domain, sameSite = 'lax', maxAge = 60 * 60 * 24 * 365 } = options;
	const valid = {
		path: /^\/[^;\s]*$/.test(path),
		domain: domain === undefined || /^[^;:/\s]+$/.test(domain),
		sameSite: ['lax', 'strict', 'none'].includes(sameSite),
		maxAge: Number.isInteger(maxAge)
	};
	for (const [name, ok] of Object.entries(valid)) {
		if (!ok) {
			const value = JSON.stringify(options[name as keyof CookieOptions]);
			throw new Error(`[svelte-i18n] cookieOptions.${name} can't be ${value}.`);
		}
	}
	return { path, domain, sameSite, maxAge };
}

function checkOrigin(origin: string): string {
	const url = URL.canParse(origin) ? new URL(origin) : undefined;
	if (!url || !/^https?:$/.test(url.protocol) || url.href !== url.origin + '/') {
		throw new Error(
			`[svelte-i18n] seo.origin must be an origin like "https://example.com", not "${origin}".`
		);
	}
	return url.origin;
}

function checkTimeZone(timeZone: string): string {
	try {
		new Intl.DateTimeFormat('en', { timeZone });
	} catch {
		throw new Error(`[svelte-i18n] timeZone "${timeZone}" is not an IANA time zone.`);
	}
	return timeZone;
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

export function setCurrentConfig(config: ResolvedI18nConfig): void {
	current = config;
}

export function getCurrentConfig(): ResolvedI18nConfig {
	if (!current) {
		throw new Error(
			'[svelte-i18n] createI18n() must be called before using translation APIs.'
		);
	}
	return current;
}

export function peekCurrentConfig(): ResolvedI18nConfig | undefined {
	return current;
}
