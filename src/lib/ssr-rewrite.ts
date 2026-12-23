import type { RequestEvent } from '@sveltejs/kit';
import {
	extractPathLocale,
	isExternalRel,
	localizeHref,
	localizeLink,
	LOCALIZED_ACTION_ATTR,
	LOCALIZED_HREF_ATTR,
	splitHref
} from './path-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

// --- Links -------------------------------------------------------------------------------------

// An `<a>` or `<form>` start tag and its attributes. Quoted values may contain `>`. Written as
// `plain* (quoted plain*)*` so it runs in linear time, even on an unterminated tag. Case-sensitive,
// like the attribute patterns: Svelte emits lowercase names.
const TAG_RE = /<(a|form)(?=[\s/>])([^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*)>/g;
const HREF_RE = /\shref=(?:"([^"]*)"|'([^']*)')/;
const ACTION_RE = /\saction=(?:"([^"]*)"|'([^']*)')/;
const QUOTED_RE = /"[^"]*"|'[^']*'/g;
const DOWNLOAD_ATTR_RE = /\sdownload(?=[\s=/]|$)/i;
const REL_ATTR_RE = /\srel=(?:"([^"]*)"|'([^']*)')/i;

/**
 * Localize the `<a href>` and `<form action>` app paths in rendered HTML for the active
 * (non-default) locale, following `localizeLink`, the rule the client applies too. Anchors with
 * `download` or `rel="external"` are skipped: they point at files or other apps, which no locale
 * prefix serves (`/fr/brochure.pdf` would 404). Each rewritten element keeps its original value in
 * a `data-i18n-*` attribute, so the client can re-localize it after a locale switch.
 *
 * With `pagePath` (the URL path being rendered), `./x` and `../x` values are resolved against it
 * first. That's what SvelteKit's `resolve()` and `base` produce while rendering (`paths.relative`,
 * the default), counting the locale segment: `../about` on `/fr/cart` is `/about`. A value that
 * resolves inside the locale is kept as written; one that leaves it is replaced by the localized
 * absolute path. In the browser, `resolve()` returns absolute paths, which the client localizes.
 */
export function rewriteLinks(
	html: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	pagePath?: string
): string {
	const resolveDot = pagePath === undefined ? undefined : dotResolver(pagePath);
	let out = '';
	let copied = 0;
	TAG_RE.lastIndex = 0;
	for (let tag = TAG_RE.exec(html); tag; tag = TAG_RE.exec(html)) {
		const [, name, attrs] = tag;
		const isAnchor = name === 'a';
		const attr = (isAnchor ? HREF_RE : ACTION_RE).exec(attrs);
		if (!attr) continue;
		const marker = isAnchor ? LOCALIZED_HREF_ATTR : LOCALIZED_ACTION_ATTR;
		if (attrs.includes(marker) || (isAnchor && isFileLink(attrs))) continue;
		const value = attr[1] ?? attr[2];
		const target = value.startsWith('.') ? resolveDot?.(value) : value;
		if (!target) continue;
		const next = localizeLink(target, null, code, config);
		if (!next || next.original === null) continue;
		const q = attr[1] === undefined ? "'" : '"';
		const at = tag.index + 1 + name.length + attr.index; // where the attribute starts in `html`
		out +=
			html.slice(copied, at) +
			`${attr[0].charAt(0)}${isAnchor ? 'href' : 'action'}=${q}${next.value}${q} ${marker}=${q}${next.original}${q}`;
		copied = at + attr[0].length;
	}
	return copied === 0 ? html : out + html.slice(copied);
}

// Leading `./` / `../` segments, as SvelteKit's resolve() renders them (`../../about`), or `.`/`..`.
const DOT_LEAD_RE = /^(?:\.\.?(?:\/|$))+/;

/**
 * Resolves `./x` / `../x` values from `pagePath` as the browser does (`../about` on `/fr/cart` is
 * `/about`), or returns `undefined` for other values. Plain string work, with the directory of each
 * leading `./` / `../` worked out once per page: `new URL()` per link costs twice as much.
 */
function dotResolver(pagePath: string): (value: string) => string | undefined {
	const pageDir = pagePath.slice(0, pagePath.lastIndexOf('/') + 1); // `/fr/cart` → `/fr/`
	const dirs = new Map<string, string>();
	return (value) => {
		const lead = DOT_LEAD_RE.exec(value)?.[0];
		if (!lead) return undefined;
		const rest = value.slice(lead.length);
		if (rest.includes('/.')) {
			const url = new URL(value, `http://h${pagePath}`); // `./a/../b`: let URL do it
			return url.pathname + url.search + url.hash;
		}
		let dir = dirs.get(lead);
		if (dir === undefined) {
			dir = pageDir;
			for (let up = lead.split('..').length - 1; up > 0 && dir.length > 1; up--) {
				dir = dir.slice(0, dir.lastIndexOf('/', dir.length - 2) + 1);
			}
			dirs.set(lead, dir);
		}
		return dir + rest;
	};
}

function isFileLink(attrs: string): boolean {
	if (attrs.includes('download') && DOWNLOAD_ATTR_RE.test(attrs.replace(QUOTED_RE, '""'))) {
		return true;
	}
	if (!attrs.includes('external')) return false;
	const rel = REL_ATTR_RE.exec(attrs);
	return isExternalRel(rel ? (rel[1] ?? rel[2]) : null);
}

// --- Redirects ---------------------------------------------------------------------------------

// SvelteKit's JSON redirect bodies (`{"type":"redirect","location":…}`) are tiny; anything larger is
// page data and is passed through unread.
const MAX_REDIRECT_JSON_BYTES = 4096;

/**
 * Keep the active locale across redirects: `redirect(303, '/login')` from a load or action on
 * `/fr/account` should land on `/fr/login`, as an unprefixed `<a href>` would. Covers the
 * `Location` header of page requests and the JSON bodies SvelteKit sends instead for
 * `__data.json` requests and enhanced form actions — client-side redirect chains don't pass
 * through `beforeNavigate`, so the client can't fix them up.
 */
export async function localizeRedirect(
	response: Response,
	event: RequestEvent,
	code: LocaleCode,
	config: ResolvedI18nConfig
): Promise<Response> {
	if (response.status >= 300 && response.status < 400) {
		const location = response.headers.get('location');
		const localized = location && localizeLocation(location, code, config, event.url);
		if (!localized) return response;
		const headers = new Headers(response.headers);
		headers.set('location', localized);
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}

	const isActionRequest = event.request.headers.get('x-sveltekit-action') === 'true';
	if (!event.isDataRequest && !isActionRequest) return response;
	if (!response.headers.get('content-type')?.startsWith('application/json')) return response;
	// A data response declares its length, so page data is skipped without reading it. An action
	// result doesn't (SvelteKit builds it with `Response.json()`), so its body has to be read.
	const declared = response.headers.get('content-length');
	if (declared === null ? !isActionRequest : !(Number(declared) <= MAX_REDIRECT_JSON_BYTES)) {
		return response;
	}

	let body: { type?: unknown; location?: unknown };
	try {
		const text = await response.clone().text();
		if (text.length > MAX_REDIRECT_JSON_BYTES) return response;
		body = JSON.parse(text);
	} catch {
		return response;
	}
	if (body?.type !== 'redirect' || typeof body.location !== 'string') return response;
	const localized = localizeLocation(body.location, code, config, event.url);
	if (!localized) return response;
	const headers = new Headers(response.headers);
	headers.delete('content-length');
	return new Response(JSON.stringify({ ...body, location: localized }), {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

/** The localized form of a same-origin, locale-free redirect target, or `undefined` to keep it. */
export function localizeLocation(
	location: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	requestUrl: URL
): string | undefined {
	if (location.startsWith('/') && !location.startsWith('//')) {
		const [path] = splitHref(location);
		if (extractPathLocale(path, config).code) return undefined;
		const localized = localizeHref(location, code, config);
		return localized === location ? undefined : localized;
	}
	let target: URL;
	try {
		target = new URL(location);
	} catch {
		return undefined; // relative (`../x`, `?q`): resolved against the already-localized URL
	}
	if (target.origin !== requestUrl.origin) return undefined;
	if (extractPathLocale(target.pathname, config).code) return undefined;
	const path = `${target.pathname}${target.search}${target.hash}`;
	const localized = localizeHref(path, code, config);
	return localized === path ? undefined : `${target.origin}${localized}`;
}
