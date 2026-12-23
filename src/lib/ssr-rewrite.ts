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

// What one pass over the HTML stops at: an `<a>` or `<form>` start tag with its attributes, or the
// start of something whose content isn't markup (`<script>`, `<style>`, `<textarea>`, a comment),
// so an `<a href>` written inside one is never rewritten. Quoted attribute values may contain `>`.
// The tag is written as `plain* (quoted plain*)*`, and non-markup content is skipped with one
// forward search rather than matched here: both keep the pass linear, even on unterminated input.
// A short comment with no `<` in it can't hold a tag, so it isn't stopped at: Svelte's hydration
// markers (`<!--[-->`, `<!---->`) are everywhere in a rendered page.
const TAG_RE =
	/<(?:(a|form)(?=[\s/>])([^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*)>|(script|style|textarea)(?=[\s/>])|(!--)(?![^<>]{0,16}-->))/gi;
const RAW_TEXT_END: Record<string, RegExp> = {
	script: /<\/script(?=[\s/>])/gi,
	style: /<\/style(?=[\s/>])/gi,
	textarea: /<\/textarea(?=[\s/>])/gi
};
// One attribute: its name and, when quoted, its value. Reading them in order means text inside
// another attribute's value (`title="see href='/x'"`) is never taken for an attribute.
const ATTR_RE = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * Where the non-markup content that `tag` opens ends in `html`, or -1 when it never does (the rest
 * of the document is then its content, as in a browser).
 */
function rawTextEnd(html: string, tag: RegExpExecArray, from: number): number {
	if (tag[4] !== undefined) {
		// `<!-->` and `<!--->` are complete comments: the closing `-->` may share the opening dashes.
		const end = html.indexOf('-->', tag.index + 2);
		return end === -1 ? -1 : end + 3;
	}
	const end = RAW_TEXT_END[tag[3].toLowerCase()];
	end.lastIndex = from;
	return end.exec(html) ? end.lastIndex : -1;
}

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
		const name = tag[1];
		if (name === undefined) {
			const end = rawTextEnd(html, tag, TAG_RE.lastIndex);
			if (end === -1) break;
			TAG_RE.lastIndex = end;
			continue;
		}
		const attrs = tag[2];
		const isAnchor = name.length === 1; // `a`, not `form`
		const attrName = isAnchor ? 'href' : 'action';
		const marker = isAnchor ? LOCALIZED_HREF_ATTR : LOCALIZED_ACTION_ATTR;
		let found: { index: number; length: number; quote: string; value: string } | undefined;
		let skip = false;
		let rel = false;
		ATTR_RE.lastIndex = 0;
		for (let a = ATTR_RE.exec(attrs); a; a = ATTR_RE.exec(attrs)) {
			const key = a[1].toLowerCase();
			if (key === marker || (isAnchor && key === 'download')) {
				skip = true;
				break;
			}
			// As in a browser, the first of a repeated attribute is the one that counts.
			if (isAnchor && key === 'rel' && !rel) {
				rel = true;
				if (isExternalRel(a[2] ?? a[3] ?? a[4] ?? '')) {
					skip = true;
					break;
				}
			}
			if (!found && key === attrName) {
				const value = a[2] ?? a[3];
				if (value !== undefined) {
					found = {
						index: a.index,
						length: a[0].length,
						quote: a[2] !== undefined ? '"' : "'",
						value
					};
				}
			}
		}
		if (skip || !found) continue;
		const target = found.value.startsWith('.') ? resolveDot?.(found.value) : found.value;
		if (!target) continue;
		const next = localizeLink(target, null, code, config);
		if (!next || next.original === null) continue;
		const at = tag.index + 1 + name.length + found.index; // where the attribute starts in `html`
		out +=
			html.slice(copied, at) +
			`${attrName}=${found.quote}${next.value}${found.quote} ${marker}=${found.quote}${next.original}${found.quote}`;
		copied = at + found.length;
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
