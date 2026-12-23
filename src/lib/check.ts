// The build's check of the translations: what a locale lacks, and messages that wouldn't show as
// meant. `compareTexts()` works on plain data; `loadTexts()` gets it by running the app's config.
import IntlMessageFormat from 'intl-messageformat';
import {
	hasSyntax,
	LITERAL,
	PLAIN_TAGS,
	prepareTags,
	QUOTED_PLACEHOLDER_RE,
	TAG,
	type AstNode
} from './icu-syntax.ts';
import { runFile, type RunOptions } from './run-file.ts';
import { readSource } from './scan.ts';
import type { LocaleCode } from './types.ts';

export type LocaleTexts = { code: LocaleCode; parent?: LocaleCode; texts?: unknown; error?: unknown };
export type AppTexts = { defaultLocale: LocaleCode; locales: LocaleTexts[] };

// --- Reading the texts ---------------------------------------------------------------------------

const ENTRY_ID = '\0svelte-i18n:texts';

// This library, as the config and the locale files see it: `createI18n()` keeps its config, and
// `typed<{ count: number }>('…')` the names its type declares.
const LIBRARY = `
export const configs = [];
export const createI18n = (config) => {
	configs.push(config);
	return new Proxy({}, { get: () => () => undefined });
};
class Typed extends String {
	constructor(text, params) {
		super(text);
		this.params = params;
	}
}
export const schema = (texts) => texts;
export const typed = (text) => new Typed(text, null);
typed.declares = (...params) => (text) => new Typed(text, params);
`;

const entryCode = (configFile: string) => `
import { configs } from '@plcharriere/svelte-i18n';
import ${JSON.stringify(configFile)};
const read = async (code, { parent, load }) => {
	try {
		const module = await load?.();
		const texts = module && typeof module === 'object' && 'default' in module ? module.default : module;
		return { code, parent, texts };
	} catch (error) {
		return { code, parent, error };
	}
};
export default await Promise.all(configs.map(async ({ defaultLocale = 'en', locales }) => ({
	defaultLocale,
	locales: await Promise.all(Object.entries(locales).map(([code, locale]) => read(code, locale)))
})));
`;

/** The texts of every locale in `configFile`, the module that calls `createI18n()`. */
export async function loadTexts(
	configFile: string,
	options: Pick<RunOptions, 'root' | 'config' | 'resolveImport' | 'isLibrary'>
): Promise<AppTexts[]> {
	const { module } = await runFile(ENTRY_ID, {
		...options,
		library: LIBRARY,
		lenient: true,
		plugin: {
			resolveId: (id) => (id === ENTRY_ID ? id : undefined),
			load: (id) => (id === ENTRY_ID ? entryCode(configFile) : undefined),
			transform: (code, id) => (/\.[mc]?ts(?:\?|$)/.test(id) ? markDeclared(code) : undefined)
		}
	});
	return module.default as AppTexts[];
}

/** Types are gone when a file runs: `typed<{ count: number }>(` becomes `typed.declares("count")(`. */
export function markDeclared(src: string): string {
	const { code } = readSource(src, false);
	let out = '';
	let copied = 0;
	for (const m of code.matchAll(/(?<![\w$.])typed\s*<\s*\{/g)) {
		const open = m.index + m[0].length - 1;
		const names: string[] = [];
		let end = open;
		// Property names sit at depth 1, after the brace or a separator.
		for (let depth = 0, expected = false; end < code.length; end++) {
			const c = code[end];
			if ('{(['.includes(c)) expected = ++depth === 1;
			else if ('})]'.includes(c) && --depth === 0) break;
			else if (depth === 1 && /[;,\n]/.test(c)) expected = true;
			else if (depth === 1 && expected && /\S/.test(c)) {
				const name = /^(?:readonly\s+)?(?:([\w$]+)|(['"])(.*?)\2)\s*\??\s*:/.exec(src.slice(end));
				if (name) {
					names.push(name[1] ?? name[3]);
					end += name[0].length - 1;
				}
				expected = false;
			}
		}
		const call = /^\}\s*>\s*(?=\()/.exec(code.slice(end));
		if (!call) continue; // an intersection, a union…: what it declares isn't all here
		out += src.slice(copied, m.index) + `typed.declares(${names.map((n) => JSON.stringify(n)).join(', ')})`;
		copied = end + call[0].length;
	}
	return out + src.slice(copied);
}

// --- Comparing them ------------------------------------------------------------------------------

type Message = {
	text: string;
	/** The names its `typed<{…}>()` declares: none without it, `null` when they can't be told. */
	declared: string[] | null;
	params: Set<string>;
	tags: Set<string>;
	error?: string;
};

export type Problem = {
	text: string;
	/** Worth a look, but often meant: it doesn't fail a build. */
	minor?: boolean;
};

const MAX_LISTED = 10;
const MAX_LINES = 20; // per locale

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !(value instanceof String);

function flatten(texts: unknown, prefix = '', out = new Map<string, unknown>()): Map<string, unknown> {
	if (!isObject(texts)) return out;
	for (const [name, value] of Object.entries(texts)) {
		if (typeof value === 'string' || value instanceof String) out.set(prefix + name, value);
		else flatten(value, `${prefix}${name}.`, out);
	}
	return out;
}

function readMessage(leaf: unknown, withTags: boolean): Message {
	const text = String(leaf);
	const declared = leaf instanceof String ? (leaf as { params?: string[] | null }).params ?? null : [];
	const message: Message = { text, declared, params: new Set(), tags: new Set() };
	if (!hasSyntax(text, withTags)) return message;
	const collect = (nodes: AstNode[]) => {
		for (const node of nodes) {
			if (node.type === LITERAL || typeof node.value !== 'string') continue; // `#` has no name
			(node.type === TAG ? message.tags : message.params).add(node.value);
			collect(node.children ?? []);
			for (const option of Object.values(node.options ?? {})) collect(option.value);
		}
	};
	try {
		const source = withTags ? prepareTags(text) : text;
		collect(new IntlMessageFormat(source, 'en', undefined, { ignoreTag: !withTags }).getAst() as AstNode[]);
	} catch (error) {
		message.error = (error as Error).message;
	}
	return message;
}

const list = (items: Iterable<string>, max = MAX_LISTED): string => {
	const all = [...items];
	const shown = all.slice(0, max).join(', ');
	return all.length > max ? `${shown} and ${all.length - max} more` : shown;
};
const count = (n: number) => `${n} text${n === 1 ? '' : 's'}`;

/** `keys`, with those of a group that is all there as one: `seo.* (12)`. `all` holds every key. */
function grouped(keys: Set<string>, all: Iterable<string>): string[] {
	const groups = new Map<string, { of: number; found: number }>();
	const parents = (key: string) => [...key.matchAll(/\./g)].map((m) => key.slice(0, m.index));
	for (const key of all) {
		for (const parent of parents(key)) {
			const group = groups.get(parent) ?? { of: 0, found: 0 };
			group.of++;
			if (keys.has(key)) group.found++;
			groups.set(parent, group);
		}
	}
	const out = new Set<string>();
	for (const key of keys) {
		const whole = parents(key).find((p) => groups.get(p)!.of > 1 && groups.get(p)!.found === groups.get(p)!.of);
		out.add(whole ? `${whole}.* (${groups.get(whole)!.of})` : key);
	}
	return [...out];
}

/**
 * What to look at in an app's texts. `tagged` holds the keys shown by `<T>` (or prefixes,
 * `errors.*`): `<` opens a tag in those only.
 */
export function compareTexts({ defaultLocale, locales }: AppTexts, tagged: Iterable<string> = []): Problem[] {
	const problems: Problem[] = [];
	const byCode = new Map(locales.map((locale) => [locale.code, locale]));
	const taggedKeys = [...tagged];
	const exact = new Set(taggedKeys);
	const prefixes = taggedKeys.filter((key) => key.endsWith('*')).map((key) => key.slice(0, -1));
	const isTagged = (key: string) => exact.has(key) || prefixes.some((prefix) => key.startsWith(prefix));

	const messages = new Map<LocaleCode, Map<string, Message>>();
	for (const { code, texts, error } of locales) {
		if (error !== undefined) {
			problems.push({ text: `${code}: not checked, its texts can't be loaded here: ${(error as Error)?.message ?? error}` });
			continue;
		}
		const own = new Map<string, Message>();
		for (const [key, leaf] of flatten(texts)) own.set(key, readMessage(leaf, isTagged(key)));
		messages.set(code, own);
	}

	// What the others are compared with: the default locale, completed by its parents'.
	const chain: LocaleCode[] = [];
	for (let code: LocaleCode | undefined = defaultLocale; code && !chain.includes(code); ) {
		chain.push(code);
		code = byCode.get(code)?.parent;
	}
	const reference = new Map<string, Message>();
	for (const code of chain) {
		for (const [key, message] of messages.get(code) ?? []) if (!reference.has(key)) reference.set(key, message);
	}
	const comparable = chain.every((code) => messages.has(code));

	// The params a page can be made to pass: those of the default text, and those any locale declares.
	// `null` when some can't be told.
	const known = (key: string): Set<string> | null => {
		const names = new Set<string>();
		for (const own of messages.values()) {
			const message = own.get(key);
			if (message?.declared === null) return null;
			for (const name of message?.declared ?? []) names.add(name);
		}
		const base = reference.get(key);
		// The default text declares its own: a name that isn't there is a mistake.
		if (!base?.declared?.length) for (const name of base?.params ?? []) names.add(name);
		return names;
	};

	for (const { code, parent } of locales) {
		const own = messages.get(code);
		if (!own) continue;
		const inReference = chain.includes(code);
		const add = (text: string, minor = false) => problems.push({ text: `${code}: ${text}`, minor });

		if (comparable && !inReference) {
			// A variant shows its parent's texts: what they lack is the parent's to fill.
			const missing = new Set(parent ? [] : [...reference.keys()].filter((key) => !own.has(key)));
			if (missing.size > 0) {
				const which = missing.size === reference.size ? '' : `: ${list(grouped(missing, reference.keys()))}`;
				add(`${missing.size} of ${count(reference.size)} missing, shown in ${defaultLocale}${which}`);
			}
			const extra = new Set([...own.keys()].filter((key) => !reference.has(key)));
			if (extra.size > 0) add(`${count(extra.size)} that ${defaultLocale} doesn't have: ${list(grouped(extra, own.keys()))}`);
		}

		const lines: Problem[] = [];
		for (const [key, message] of own) {
			const line = (text: string, minor = false) => lines.push({ text: `${key} ${text}`, minor });
			if (message.error) {
				const shown = isTagged(key) ? '<T> shows it as plain text' : 'it shows nothing';
				line(`can't be read (${message.error}), so ${shown}: ${message.text}`);
				continue;
			}
			const quoted = QUOTED_PLACEHOLDER_RE.test(message.text);
			if (quoted) line(`shows a {placeholder} as text: ICU reads the apostrophe before it as a quote. Use ’ or '': ${message.text}`);
			const base = reference.get(key);
			if (!comparable || !base || base.error) continue;
			const theirs = message === base ? "its typed<…>() doesn't declare" : `${defaultLocale} doesn't`;
			const compare = (added: string[], left: string[]) => {
				if (added.length > 0) line(`uses ${added.join(', ')}, which ${theirs}${left.length > 0 ? `, and not ${left.join(', ')}` : ''}`);
				else if (left.length > 0) line(`leaves out ${left.join(', ')}`, true);
			};
			const names = known(key);
			compare(
				[...message.params].filter((name) => names && !names.has(name)).map((name) => `{${name}}`),
				quoted ? [] : [...base.params].filter((name) => !message.params.has(name)).map((name) => `{${name}}`)
			);
			const only = (tags: Set<string>, others: Set<string>) =>
				[...tags].filter((tag) => !others.has(tag) && !PLAIN_TAGS.includes(tag)).map((tag) => `<${tag}>`);
			compare(only(message.tags, base.tags), only(base.tags, message.tags));
		}
		for (const { text, minor } of lines.slice(0, MAX_LINES)) add(text, minor);
		if (lines.length > MAX_LINES) {
			const rest = lines.slice(MAX_LINES);
			add(`${rest.length} more messages to look at`, rest.every(({ minor }) => minor));
		}
	}
	return problems;
}
