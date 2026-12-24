// The texts of a page come in parts: its own, and those of the layouts it sits in, which the next page
// needs too. The browser keeps the layouts' and says which it has when it asks for a page's data, so
// the server sends each of them once. A server that isn't told sends everything.
import type { Dictionary, I18nPageData, LocaleCode } from './types.ts';

export type Texts = Record<LocaleCode, Dictionary>;

/** On a request for a page's data: the ids of the parts the browser has. */
export const HELD_HEADER = 'x-svelte-i18n-held';

const held = new Map<string, Texts>();

/** The parts of a page's texts: `undefined` for one that was left out and isn't held here. */
export function textsOf({ dictionaries = {}, shared = [] }: I18nPageData): (Texts | undefined)[] {
	const parts: (Texts | undefined)[] = [dictionaries];
	for (const part of shared) {
		// Not on the server, where they'd pile up: it has the full dictionaries.
		if (part.dictionaries && typeof window !== 'undefined') held.set(part.id, part.dictionaries);
		parts.push(part.dictionaries ?? held.get(part.id));
	}
	return parts;
}

/**
 * Browser only: say which parts are held on every request SvelteKit makes for a page's data. It has no
 * option for a header, and calls `window.fetch` for it so that it can be wrapped.
 */
export function announceHeldTexts(): void {
	const send = window.fetch;
	window.fetch = (input, init) => {
		if (held.size === 0 || !isPageData(input)) return send(input, init);
		const headers = new Headers(init?.headers);
		headers.set(HELD_HEADER, [...held.keys()].join());
		return send(input, { ...init, headers });
	};
}

function isPageData(input: RequestInfo | URL): boolean {
	// SvelteKit gives an address, not a `Request`.
	if (input instanceof Request || !String(input).includes('__data.json')) return false;
	const { origin, pathname } = new URL(input, window.location.href);
	return origin === window.location.origin && pathname.endsWith('__data.json');
}

/** `shared` without the texts of the parts that `request` says the browser has. */
export function withoutHeld(shared: I18nPageData['shared'], request: Request): I18nPageData['shared'] {
	const ids = request.headers.get(HELD_HEADER)?.split(',') ?? [];
	return shared?.map((part) => (ids.includes(part.id) ? { id: part.id } : part));
}

/** An id for a part, from what it holds (cyrb53, 53 bits): another text, locale or key, another id. */
export function idOf(texts: Texts): string {
	const json = JSON.stringify(texts);
	let a = 0xdeadbeef;
	let b = 0x41c6ce57;
	for (let i = 0; i < json.length; i++) {
		const c = json.charCodeAt(i);
		a = Math.imul(a ^ c, 2654435761);
		b = Math.imul(b ^ c, 1597334677);
	}
	a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
	b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
	return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
