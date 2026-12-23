import { getActiveLocale, getClientPageData, isClientLocalePending } from './active-locale.ts';
import { getCurrentConfig } from './config.ts';
import { resolveMessage, resolveMessageIn, type MessageEntry } from './dictionary.ts';
import { formatMessage, formatRich, type RichPart } from './icu.ts';
import { PLAIN_TAGS } from './icu-syntax.ts';
import type { TagSnippet } from './types.ts';
import { warnOnce } from './warnings.ts';

let revision = $state(0);

export function bumpTranslationRevision(): void {
	revision++;
}

export function t(
	key: string,
	params?: Record<string, unknown>
): string {
	const found = find(key);
	return found ? formatMessage(found.formatLocale, found.message, params, { key }) : '';
}

/** The snippet a page gave `<T>` for the tag `name`. Every object also has a `toString`, a `valueOf`…,
 *  which Svelte's props pass for their own when asked with `Object.hasOwn()`, but don't list. */
export const snippetOf = (given: Record<string, unknown>, name: string): TagSnippet | undefined =>
	typeof given[name] === 'function' && Object.keys(given).includes(name) ? (given[name] as TagSnippet) : undefined;

/** `t()` for `<T>`: the message's texts and `<tags>`, in order. `given` holds the page's snippets. */
export function rich(
	key: string,
	params: Record<string, unknown> | undefined,
	given: Record<string, unknown>
): RichPart[] {
	const found = find(key);
	if (!found) return [];
	const parts = formatRich(found.formatLocale, found.message, params, { key });
	const check = (list: RichPart[]) => {
		for (const part of list) {
			if (typeof part === 'string') continue;
			if (!snippetOf(given, part.name) && !PLAIN_TAGS.includes(part.name)) {
				warnOnce(
					'missing-tag',
					`${found.locale}::${key}::${part.name}`,
					`<T key="${key}"> has no snippet for the <${part.name}> of its message (locale ` +
						`"${found.locale}"): its content is shown as plain text.`
				);
			}
			check(part.children);
		}
	};
	check(parts);
	return parts;
}

/** The message of `key` in the active locale, tracked: a switch or a navigation runs it again. */
function find(key: string): MessageEntry | undefined {
	revision;
	const config = getCurrentConfig();
	// In the browser: the rendered page's own locale and dictionaries (see client.svelte.ts).
	const page = getClientPageData();
	if (page?.dictionaries) {
		return resolveMessageIn(page.dictionaries, key, page.locale, config);
	}
	const active = getActiveLocale();
	// A t() that runs in the browser before the page data carries a locale has nothing to look
	// in. It re-runs when the data arrives, so don't report keys as missing (or throw, in strict
	// mode) in the meantime.
	const quiet = active === undefined && isClientLocalePending();
	const locale = active ?? config.defaultLocale;
	return resolveMessage(key, locale, config, quiet);
}
