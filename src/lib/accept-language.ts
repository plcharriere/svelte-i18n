import { languageTag } from './intl-locale.ts';
import type { LocaleCode, ResolvedI18nConfig } from './types.ts';

// Browsers send a handful of languages; the header is the client's to write.
const MAX_LANGUAGES = 20;

type Likely = { language: string; script?: string };
type Known = { byTag: Map<string, LocaleCode>; likely: [code: LocaleCode, likely: Likely | undefined][] };
const known = new WeakMap<ResolvedI18nConfig, Known>();

/** A tag's language and the script it's most likely written in: `zh-TW` is `zh`, `Hant`. */
function likely(tag: string): Likely | undefined {
	try {
		return new Intl.Locale(tag).maximize();
	} catch {
		return undefined; // not a language tag
	}
}

function knownLocales(config: ResolvedI18nConfig): Known {
	let entry = known.get(config);
	if (!entry) {
		// The default locale first: among variants of a language, it's the one to prefer.
		const codes = [config.defaultLocale, ...config.codes.filter((c) => c !== config.defaultLocale)];
		entry = {
			byTag: new Map(codes.map((code) => [languageTag(code).toLowerCase(), code])),
			likely: codes.map((code) => [code, likely(languageTag(code))])
		};
		known.set(config, entry);
	}
	return entry;
}

/**
 * The configured locale that suits an `Accept-Language` header best, or `undefined`. For each language
 * the visitor wants, most wanted first: that locale (`fr-CH`), or a more general one (`fr`), or a
 * variant of the same language (`pt-BR` for `pt-PT`), in the script they read if there is one.
 */
export function localeFromHeader(
	header: string | null,
	config: ResolvedI18nConfig
): LocaleCode | undefined {
	if (!header) return undefined;
	const wanted: { tag: string; quality: number }[] = [];
	for (const part of header.split(',', MAX_LANGUAGES)) {
		const [tag, ...params] = part.split(';').map((s) => s.trim().toLowerCase());
		const q = params.find((p) => p.startsWith('q='));
		const quality = q === undefined ? 1 : Number(q.slice(2));
		if (tag && tag !== '*' && quality > 0) wanted.push({ tag, quality });
	}
	wanted.sort((a, b) => b.quality - a.quality);

	const { byTag, likely: locales } = knownLocales(config);
	for (const { tag } of wanted) {
		const exact = byTag.get(tag);
		if (exact) return exact;
		const want = likely(tag);
		if (!want) continue;
		const readable = locales.filter(([, l]) => l?.language === want.language);
		const sameScript = readable.filter(([, l]) => l?.script === want.script).map(([code]) => code);
		for (let cut = tag.lastIndexOf('-'); cut > 0; cut = tag.lastIndexOf('-', cut - 1)) {
			const general = byTag.get(tag.slice(0, cut));
			if (general && sameScript.includes(general)) return general;
		}
		const code = sameScript[0] ?? readable[0]?.[0];
		if (code) return code;
	}
	return undefined;
}
