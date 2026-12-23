import type { LocaleCode } from './types.ts';

const tags = new Map<LocaleCode, string | undefined>();

/**
 * The BCP 47 tag `Intl` should format a locale with. Any string can be a locale code (and a URL
 * prefix), but `Intl` throws a RangeError on `zh_TW`, which would blank every ICU message of that
 * locale. Underscores are read as hyphens; a code `Intl` still rejects gets `undefined` (the
 * runtime's default locale). Cached: bounded by the configured codes.
 */
export function intlLocale(code: LocaleCode): string | undefined {
	if (tags.has(code)) return tags.get(code);
	let tag: string | undefined;
	for (const candidate of [code, code.replace(/_/g, '-')]) {
		try {
			tag = Intl.getCanonicalLocales(candidate)[0];
			break;
		} catch {
			// not a valid tag: try the next spelling
		}
	}
	tags.set(code, tag);
	return tag;
}

/** The language tag to publish for a locale (`<html lang>`, `hreflang`): `zh-TW` for `zh_TW`. A code
 *  that isn't a tag in any spelling is published as it is. */
export function languageTag(code: LocaleCode): string {
	return intlLocale(code) ?? code;
}
