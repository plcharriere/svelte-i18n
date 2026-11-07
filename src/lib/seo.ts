import { extractPathLocale, hasTrailingSlash, localizePath } from './path-locale.ts';
import { getCurrentConfig } from './config.ts';
import { getActiveLocale } from './active-locale.ts';
import { domainForLocale } from './resolver.ts';
import type { ResolvedI18nConfig, SeoLinks } from './types.ts';

export function getSeoLinks(options?: {
	url?: URL | string;
	locale?: string;
}): SeoLinks | undefined {
	const config = getCurrentConfig();
	// Read the URL even when SEO is off: in a `load`, that's what makes SvelteKit re-run it on
	// client navigation — and the root layout load is what delivers each route's pruned
	// dictionaries. Without this, `seo: false` would leave the browser with the first route's keys.
	if (options?.url instanceof URL) void options.url.pathname;
	if (!config.seo) return undefined;
	const url = new URL(
		typeof options?.url === 'string'
			? options.url
			: options?.url?.toString() ??
				(typeof window !== 'undefined'
					? window.location.href
					: 'http://localhost/')
	);
	const activeLocale =
		options?.locale ?? getActiveLocale() ?? config.defaultLocale;

	const canonicalPath = stripLocaleFromPath(url.pathname, config);
	// A locale root the server served with a trailing slash (`/fr/`, under `trailingSlash:
	// 'always'`) keeps it, so canonical/alternates match the URL that actually renders.
	const trailingSlash = hasTrailingSlash(url.pathname, config);

	const href = (code: string) =>
		buildLocaleHref(url, canonicalPath, code, config, trailingSlash);

	const alternates: SeoLinks['alternates'] = [];
	for (const code of config.codes) {
		const h = href(code);
		if (h) alternates.push({ hreflang: code, href: h });
	}

	return {
		canonical: href(activeLocale) ?? url.toString(),
		alternates,
		xDefault: href(config.defaultLocale)
	};
}

function stripLocaleFromPath(
	pathname: string,
	config: ResolvedI18nConfig
): string {
	if (config.mode !== 'path') return pathname || '/';
	const { rest } = extractPathLocale(pathname, config);
	return rest || '/';
}

function buildLocaleHref(
	url: URL,
	canonicalPath: string,
	code: string,
	config: ResolvedI18nConfig,
	trailingSlash: boolean
): string | undefined {
	if (config.mode === 'path') {
		const target = new URL(url);
		target.pathname = localizePath(canonicalPath, code, config, trailingSlash);
		target.search = '';
		return target.toString();
	}
	if (config.mode === 'cookie') {
		// Like the other modes, drop unrelated query params (`?utm_source=…`); keep only `lang`.
		const target = new URL(url);
		target.pathname = canonicalPath;
		target.search =
			code === config.defaultLocale ? '' : `?lang=${encodeURIComponent(code)}`;
		return target.toString();
	}
	// Domain mode: a locale with no domain of its own (none configured, or only ones inherited
	// from a parent that owns them) has no URL, so it gets no alternate.
	const host = domainForLocale(code, config);
	if (!host) return undefined;
	const target = new URL(url);
	target.host = host;
	target.pathname = canonicalPath;
	target.search = '';
	return target.toString();
}
