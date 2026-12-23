import { extractPathLocale, hasTrailingSlash, localizePath } from './path-locale.ts';
import { getCurrentConfig } from './config.ts';
import { getActiveLocale } from './active-locale.ts';
import { languageTag } from './intl-locale.ts';
import { domainForLocale } from './resolver.ts';
import { notice } from './warnings.ts';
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
	// The page's URL without its query (`?utm_source=…`), but for the parameters the app keeps, and
	// without its fragment: neither names a page. In the browser the URL can carry a `#hash`, which
	// the server never sees.
	const url = new URL(
		options?.url ?? (typeof window !== 'undefined' ? window.location.href : 'http://localhost/')
	);
	const kept = new URLSearchParams();
	for (const name of config.seoKeepParams) {
		if (config.mode === 'cookie' && name === 'lang') continue; // set per locale below
		for (const value of url.searchParams.getAll(name)) kept.append(name, value);
	}
	url.search = kept.toString();
	url.hash = '';
	if (url.hostname === 'sveltekit-prerender' && config.mode !== 'domain') {
		notice(
			'seo-origin',
			`Prerendering without SvelteKit's \`paths.origin\`: ` +
				(config.seoOrigin
					? `its crawler doesn't follow the hreflang links to "${config.seoOrigin}", so it can miss ` +
						`the translated pages. Set \`paths.origin\` to the same URL.`
					: `canonical and hreflang URLs point to "${url.origin}". Set it to the site's URL.`)
		);
	}
	if (config.seoOrigin) {
		const origin = new URL(config.seoOrigin);
		url.protocol = origin.protocol;
		if (config.mode !== 'domain') {
			url.port = '';
			url.host = origin.host;
		}
	}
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
		if (h) alternates.push({ hreflang: languageTag(code), href: h });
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
	const target = new URL(url);
	if (config.mode === 'path') {
		target.pathname = localizePath(canonicalPath, code, config, trailingSlash);
	} else if (config.mode === 'cookie') {
		target.pathname = canonicalPath;
		if (code !== config.defaultLocale) target.searchParams.set('lang', code);
	} else {
		// Domain mode: a locale with no domain of its own (none configured, or only ones inherited
		// from a parent that owns them) has no URL, so it gets no alternate.
		const host = domainForLocale(code, config);
		if (!host) return undefined;
		target.port = ''; // setting a host without a port would keep the request's
		target.host = host;
		target.pathname = canonicalPath;
	}
	return target.toString();
}
