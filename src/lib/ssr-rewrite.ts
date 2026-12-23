import type { RequestEvent } from '@sveltejs/kit';
import {
	dotResolver,
	extractPathLocale,
	isExternalRel,
	localizeHref,
	localizeLink,
	LOCALIZED_ACTION_ATTR,
	LOCALIZED_FORMACTION_ATTR,
	LOCALIZED_HREF_ATTR,
	splitHref
} from './path-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

// --- Links -------------------------------------------------------------------------------------

// What the pass over the HTML stops at:
// 1. elements that hold a link, to read their attributes: `<a>`, `<form>`, and the few `<button>` and
//    `<input>` with a `formaction`;
// 2. elements that contain text, not markup: that text is skipped;
// 3. any other tag, unless its attributes are plain to see (values without `<` or `>`, quotes around
//    whole values): they are skipped, so that a tag written in one of them isn't taken for a tag;
// 4. comments, skipped too, but for short ones without a `<`: Svelte's hydration markers
//    (`<!--[-->`, `<!---->`) are everywhere in a rendered page.
// Nothing is scanned twice, and no part of the pattern can match a text in two ways, so the pass is
// linear on any input.
const TAG_RE =
	/<(?:(a|form|(?:button|input)(?=[^<>]*formaction))(?=[\s/>])|(script|style|textarea|title)(?=[\s/>])|([a-z])(?![^<>"'=]*(?:=\s*(?:"[^"<>]*"|'[^'<>]*'|[^\s"'<>])[^<>"'=]*)*>)|(!--)(?![^<>]{0,16}-->))/gi;
// A button that 3. stopped at: its `formaction` may come after the odd attribute.
const BUTTON_RE = /(button|input)(?=[\s/>])/iy;
const LINK_ATTRS: Record<string, [name: string, marker: string]> = {
	a: ['href', LOCALIZED_HREF_ATTR],
	form: ['action', LOCALIZED_ACTION_ATTR],
	button: ['formaction', LOCALIZED_FORMACTION_ATTR],
	input: ['formaction', LOCALIZED_FORMACTION_ATTR]
};
const RAW_TEXT_END: Record<string, RegExp> = {
	script: /<\/script(?=[\s/>])/gi,
	style: /<\/style(?=[\s/>])/gi,
	textarea: /<\/textarea(?=[\s/>])/gi,
	title: /<\/title(?=[\s/>])/gi
};
// One attribute, read where the last one ended: what precedes it, its name, and its value, double
// quoted, single quoted or bare. The last group is a quote that opens a value and never closes.
const ATTR_RE =
	/([\s/]*)([^\s/>][^\s=/>]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)|(["'])))?/y;
// The rest of a tag's name and all its attributes at once.
const ATTRS_RE =
	/[^\s/>]*(?:[\s/]*[^\s/>][^\s=/>]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>][^\s>]*))?)*[\s/]*/y;

/**
 * Localize the `<a href>`, `<form action>` and `formaction` app paths in rendered HTML for the active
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
	scan: for (let tag = TAG_RE.exec(html); tag; tag = TAG_RE.exec(html)) {
		if (tag[4] !== undefined) {
			// `<!-->` and `<!--->` are complete comments: the closing `-->` may share the opening dashes.
			const end = html.indexOf('-->', tag.index + 2);
			if (end === -1) break; // the rest of the document is its content, as in a browser
			TAG_RE.lastIndex = end + 3;
			continue;
		}
		let name: string | undefined = tag[1];
		if (tag[3] !== undefined) {
			BUTTON_RE.lastIndex = tag.index + 1;
			name = BUTTON_RE.exec(html)?.[1];
			if (name) TAG_RE.lastIndex = BUTTON_RE.lastIndex;
		}
		if (name === undefined) {
			ATTRS_RE.lastIndex = TAG_RE.lastIndex;
			ATTRS_RE.exec(html);
			TAG_RE.lastIndex = ATTRS_RE.lastIndex;
			if (tag[2] !== undefined) {
				const end = RAW_TEXT_END[tag[2].toLowerCase()];
				end.lastIndex = TAG_RE.lastIndex;
				if (!end.exec(html)) break;
				TAG_RE.lastIndex = end.lastIndex;
			}
			continue;
		}
		const [attrName, marker] = LINK_ATTRS[name.toLowerCase()];
		const isAnchor = attrName === 'href';
		let found: { start: number; end: number; quote: string; value: string } | undefined;
		let skip = false;
		// As in a browser, the first of a repeated attribute is the one that counts.
		let rel = false;
		let link = false;
		let at = TAG_RE.lastIndex;
		ATTR_RE.lastIndex = at;
		for (let a = ATTR_RE.exec(html); a; a = ATTR_RE.exec(html)) {
			if (a[6] !== undefined) break scan; // the rest of the document is that value
			at = ATTR_RE.lastIndex;
			const key = a[2].toLowerCase();
			const value = a[3] ?? a[4] ?? a[5];
			if (key === marker || (isAnchor && key === 'download')) skip = true;
			else if (isAnchor && key === 'rel' && !rel) {
				rel = true;
				if (isExternalRel(value ?? '')) skip = true;
			} else if (key === attrName && !link) {
				link = true;
				if (value === undefined) continue;
				found = {
					start: a.index + a[1].length,
					end: at,
					quote: a[4] !== undefined ? "'" : '"',
					value: a[5] === undefined ? value : value.replace(/"/g, '&quot;') // gets quotes
				};
			}
		}
		if (html.indexOf('>', at) === -1) break; // the tag never closes: not an element
		TAG_RE.lastIndex = at;
		if (skip || !found) continue;
		const target = found.value.startsWith('.') ? resolveDot?.(found.value) : found.value;
		if (!target) continue;
		const next = localizeLink(target, null, code, config);
		if (!next || next.original === null) continue;
		out +=
			html.slice(copied, found.start) +
			`${attrName}=${found.quote}${next.value}${found.quote} ${marker}=${found.quote}${next.original}${found.quote}`;
		copied = found.end;
	}
	return copied === 0 ? html : out + html.slice(copied);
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
	// On the server `resolve('/login')` is relative to the page, locale segment included: `../login`
	// on `/fr/account`, which is `/login`.
	const path = location.startsWith('.') ? dotResolver(requestUrl.pathname)(location) : location;
	if (path?.startsWith('/') && !path.startsWith('//')) {
		if (extractPathLocale(splitHref(path)[0], config).code) return undefined;
		const localized = localizeHref(path, code, config);
		return localized === path ? undefined : localized;
	}
	let target: URL;
	try {
		target = new URL(location);
	} catch {
		return undefined; // `?q` or `x`: stays under the already-localized URL
	}
	if (target.origin !== requestUrl.origin) return undefined;
	if (extractPathLocale(target.pathname, config).code) return undefined;
	const href = `${target.pathname}${target.search}${target.hash}`;
	const localized = localizeHref(href, code, config);
	return localized === href ? undefined : `${target.origin}${localized}`;
}
