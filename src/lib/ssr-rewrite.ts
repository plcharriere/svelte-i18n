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

// A root-relative (`/about`) or dot-relative (`./about`, `../about`) `href` / `action` attribute
// anywhere in the HTML. Case-sensitive: Svelte emits lowercase attribute names, and the `i` flag
// would more than double the scan time.
const LINK_ATTR_RE = /\s(href|action)=(["'])(\/[^"']*|\.\.?(?:\/[^"']*)?)\2/g;
const QUOTED_RE = /"[^"]*"|'[^']*'/g;
const SKIP_HINT_RE = /data-i18n-|download|external/;
const DOWNLOAD_ATTR_RE = /\sdownload(?=[\s=>/]|$)/i;
const REL_ATTR_RE = /\srel=(["'])([^"']*)\1/i;
// The rest of a tag up to its closing `>`, skipping quoted attribute values (which may contain
// `>`). Written as an unrolled loop — `normal* (quoted normal*)*` — so it matches in linear time and
// can't backtrack catastrophically on an unterminated tag.
const TAG_REST_RE = /[^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/y;

/**
 * Localize root-relative `<a href>` and `<form action>` values in rendered HTML for the active
 * (non-default) locale, following `localizeLink` — the rule the client applies after a locale
 * switch. Anchors with `download` or `rel="external"` are skipped: they point at files or other
 * apps, which reroute never serves under a locale prefix (`/fr/brochure.pdf` would 404).
 *
 * With `pagePath` (the URL path being rendered), `./x` and `../x` values are resolved against it
 * first. That's what SvelteKit's `resolve()` and `base` produce while rendering (`paths.relative`,
 * the default), counting the locale segment: `../about` on `/fr/cart` is `/about`. A value that
 * resolves inside the locale is kept as written; one that leaves it is replaced by the localized
 * absolute path. In the browser, `resolve()` returns absolute paths, which the client localizes.
 *
 * Work is proportional to the links, not the page: scan for root- or dot-relative `href=` / `action=`
 * attributes, then check each one sits inside an `<a>` / `<form>` tag by stepping back to its `<`
 * (Svelte escapes `<` in attribute values) and forward to the tag's `>`.
 */
export function rewriteLinks(
	html: string,
	code: LocaleCode,
	config: ResolvedI18nConfig,
	pagePath?: string
): string {
	let out = '';
	let copied = 0;
	let dir: string[] | undefined;
	LINK_ATTR_RE.lastIndex = 0;
	for (let m = LINK_ATTR_RE.exec(html); m; m = LINK_ATTR_RE.exec(html)) {
		const [match, attrName, quote, value] = m;
		const relative = value.charCodeAt(0) === 46; // '.'
		if (relative ? pagePath === undefined : value.charCodeAt(1) === 47) continue; // `//host/…`
		const isAnchor = attrName === 'href';
		const tagName = isAnchor ? 'a' : 'form';
		const tagStart = html.lastIndexOf('<', m.index);
		if (tagStart < copied || !html.startsWith(tagName, tagStart + 1)) continue;
		const nameEnd = tagStart + 1 + tagName.length;
		if (!isNameEnd(html.charCodeAt(nameEnd))) continue; // `<abbr`, `<area`, `<formula`…
		TAG_REST_RE.lastIndex = nameEnd;
		if (!TAG_REST_RE.test(html)) continue;
		const tagEnd = TAG_REST_RE.lastIndex;
		if (tagEnd <= m.index) continue; // the match is in text after the tag, not an attribute
		const tag = html.slice(tagStart, tagEnd);
		const marker = isAnchor ? LOCALIZED_HREF_ATTR : LOCALIZED_ACTION_ATTR;
		// One scan for the rare cases: already localized, or (anchors) a file / external link.
		if (SKIP_HINT_RE.test(tag)) {
			if (tag.includes(marker) || (isAnchor && isFileLink(tag))) continue;
		}
		let target = value;
		if (relative) {
			dir ??= pagePath!.split('/').slice(1, -1); // `/fr/shop` → ['fr']
			target = resolveDotPath(value, dir, pagePath!);
		}
		const next = localizeLink(target, null, code, config);
		if (!next || next.original === null || next.value === target) continue;
		out +=
			html.slice(copied, m.index) +
			`${match.charAt(0)}${attrName}=${quote}${next.value}${quote} ${marker}=${quote}${next.original}${quote}`;
		copied = m.index + match.length;
		LINK_ATTR_RE.lastIndex = tagEnd;
	}
	return copied === 0 ? html : out + html.slice(copied);
}

/**
 * Resolve a `./x` / `../x` value against the page's directory segments, as the browser would. A
 * string walk instead of `new URL()`, which costs several times more per link; values with dot
 * segments past the leading ones (`./a/../b`) take the `URL` route.
 */
function resolveDotPath(value: string, dir: string[], pagePath: string): string {
	let i = 0;
	let up = 0;
	for (;;) {
		if (value.startsWith('./', i)) i += 2;
		else if (value.startsWith('../', i)) (i += 3), up++;
		else if (i === value.length - 1 && value.charCodeAt(i) === 46) i += 1; // `.`
		else if (i === value.length - 2 && value.startsWith('..', i)) (i += 2), up++;
		else break;
	}
	const rest = value.slice(i);
	if (rest.includes('/.')) {
		const url = new URL(value, `http://h${pagePath}`);
		return url.pathname + url.search + url.hash;
	}
	let path = '/';
	for (let s = 0; s < dir.length - up; s++) path += dir[s] + '/';
	return path + rest;
}

/** Whitespace, `/` or `>`: the character after a complete tag name. */
function isNameEnd(c: number): boolean {
	return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 47 || c === 62;
}

function isFileLink(tag: string): boolean {
	if (tag.includes('download') && DOWNLOAD_ATTR_RE.test(tag.replace(QUOTED_RE, '""'))) {
		return true;
	}
	return tag.includes('external') && isExternalRel(REL_ATTR_RE.exec(tag)?.[2] ?? null);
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
	const length = Number(response.headers.get('content-length'));
	if (!(length > 0 && length <= MAX_REDIRECT_JSON_BYTES)) return response;

	let body: { type?: unknown; location?: unknown };
	try {
		body = JSON.parse(await response.clone().text());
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
