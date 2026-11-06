import { getCurrentConfig } from './config.ts';
import { resolveMessageIn } from './dictionary.ts';
import { formatMessage } from './icu.ts';
import type { I18nPageData } from './types.ts';

export type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * A `t()` for universal loads (`+page.ts`, `+layout.ts`), bound to the page's i18n data:
 *
 *   export const load = async ({ parent }) => {
 *     const t = translator(await parent());
 *     return { title: t('cart.title') };
 *   };
 *
 * In the browser these loads run before `<I18n />` has the new page's locale and dictionaries, so
 * the global `t()` would answer with the previous page's. This one translates in the data's locale
 * from the data's dictionaries, on the server and in the browser alike. A locale switch re-runs the
 * load (new URL, or `invalidateAll` in cookie mode), so the result stays current.
 *
 * `data` is anything carrying the root layout's `i18n`: `await parent()`, or `data` in the root
 * `+layout.ts`.
 */
export function translator(data: { i18n?: I18nPageData }): Translate {
	const i18n = data?.i18n;
	if (!i18n) {
		throw new Error(
			'[svelte-i18n] translator(): no `i18n` in this data. Pass `await parent()` (or `data` in ' +
				'the root +layout.ts); the root +layout.server.ts load must return `i18n`.'
		);
	}
	const config = getCurrentConfig();
	const dictionaries = i18n.dictionaries ?? {};
	return (key, params) => {
		const entry = resolveMessageIn(dictionaries, key, i18n.locale, config);
		return entry ? formatMessage(entry.formatLocale, entry.message, params, { key }) : '';
	};
}
