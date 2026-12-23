import IntlMessageFormat, { type Formatters } from 'intl-messageformat';
import { peekCurrentConfig } from './config.ts';
import {
	DATE,
	hasSyntax,
	LITERAL,
	NUMBER,
	PLURAL,
	prepareTags,
	SELECT,
	TAG,
	TIME,
	type AstNode
} from './icu-syntax.ts';
import { intlLocale } from './intl-locale.ts';
import { warnOnce } from './warnings.ts';

type Cache = Map<string, IntlMessageFormat>;
type ArgKind = 'variable' | 'number' | 'date' | 'select';
type ArgInfo = Map<string, ArgKind>;

// Every argument of a message, whichever branch it sits in. When some sit inside a `select` or
// `plural` branch, the AST is kept too, to tell which ones a given call actually needs.
type ArgAnalysis = { all: ArgInfo; ast?: AstNode[]; tags: TagValues };

/** A tag of a message shown by `<T>`, with what's inside it. A class, so that a parameter's value is
 *  never taken for one. */
export class RichTag {
	constructor(
		readonly name: string,
		readonly children: RichPart[]
	) {}
}
export type RichPart = string | RichTag;

// What intl-messageformat calls for each tag. It looks tags up among the parameters: the prefix keeps
// a `<name>` tag and a `{name}` parameter apart.
type TagValues = Record<string, (children: unknown[]) => RichTag>;
const TAG_PREFIX = '<';

const formatterCache: Map<string, Cache> = new Map();
const argInfoCache: Map<string, ArgAnalysis> = new Map();

// One set of Intl formatters shared by every compiled message. By default each message makes its
// own, which is about a third of its memory. Keyed, like intl-messageformat's, by the arguments.
const intlCache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat | Intl.PluralRules>();
function shared<A extends unknown[], T extends Intl.NumberFormat | Intl.DateTimeFormat | Intl.PluralRules>(
	kind: string,
	make: (...args: A) => T
): (...args: A) => T {
	return (...args) => {
		const key = kind + JSON.stringify(args);
		let formatter = intlCache.get(key) as T | undefined;
		if (!formatter) intlCache.set(key, (formatter = make(...args)));
		return formatter;
	};
}
const dateTimeFormat = shared('d', (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) =>
	new Intl.DateTimeFormat(...args)
);
const formatters: Formatters = {
	// intl-messageformat types these options itself, slightly wider than TypeScript's `Intl` ones.
	getNumberFormat: shared('n', (...args: Parameters<Formatters['getNumberFormat']>) =>
		new Intl.NumberFormat(...(args as ConstructorParameters<typeof Intl.NumberFormat>))
	),
	getDateTimeFormat: (locales, options) =>
		dateTimeFormat(locales, { timeZone: peekCurrentConfig()?.timeZone, ...options }),
	getPluralRules: shared('p', (...args: ConstructorParameters<typeof Intl.PluralRules>) =>
		new Intl.PluralRules(...args)
	)
};

// The same text compiles differently for `t()`, where tags are text, and for `<T>`.
const cacheKey = (message: string, tags: boolean) => (tags ? '\0' + message : message);

function getFormatter(locale: string, message: string, tags: boolean): IntlMessageFormat {
	let perLocale = formatterCache.get(locale);
	if (!perLocale) {
		perLocale = new Map();
		formatterCache.set(locale, perLocale);
	}
	const key = cacheKey(message, tags);
	let formatter = perLocale.get(key);
	if (!formatter) {
		const options = { ignoreTag: !tags, formatters };
		const source = tags ? prepareTags(message) : message;
		const parsed = new IntlMessageFormat(source, intlLocale(locale), undefined, options);
		// The parser leaves the AST's objects in a form V8 stores as hash tables. A plain copy takes a
		// third of the memory for as long as the message is cached, and formats faster.
		const ast = JSON.parse(JSON.stringify(parsed.getAst()), (_, node) => {
			if (node?.type === TAG) node.value = TAG_PREFIX + node.value;
			return node;
		}) as ReturnType<typeof parsed.getAst>;
		formatter = new IntlMessageFormat(ast, intlLocale(locale), undefined, options);
		perLocale.set(key, formatter);
	}
	return formatter;
}

function analyzeArgs(message: string, formatter: IntlMessageFormat, tags: boolean): ArgAnalysis {
	const key = cacheKey(message, tags);
	const cached = argInfoCache.get(key);
	if (cached) return cached;
	const ast = formatter.getAst() as unknown as AstNode[];
	const all: ArgInfo = new Map();
	const found: TagValues = {};
	const analysis: ArgAnalysis = collectArgs(ast, all, found) ? { all, ast, tags: found } : { all, tags: found };
	argInfoCache.set(key, analysis);
	return analysis;
}

function recordArg(node: AstNode, info: ArgInfo): void {
	const name = node.value!;
	if (node.type === NUMBER || node.type === PLURAL) info.set(name, 'number');
	else if (node.type === DATE || node.type === TIME) info.set(name, 'date');
	else if (node.type === SELECT) info.set(name, 'select');
	// A plain `{x}` doesn't override a typed use of the same name elsewhere.
	else if (!info.has(name)) info.set(name, 'variable');
}

/** Record every argument and tag under `nodes`. Returns whether some arguments sit inside a branch. */
function collectArgs(nodes: AstNode[], info: ArgInfo, tags: TagValues, inBranch = false): boolean {
	let nested = false;
	for (const node of nodes) {
		if (node.type === LITERAL || typeof node.value !== 'string') continue;
		if (node.type === TAG) {
			const name = node.value.slice(TAG_PREFIX.length);
			tags[node.value] = (children) => new RichTag(name, toParts(children));
			if (collectArgs(node.children ?? [], info, tags, inBranch)) nested = true;
			continue;
		}
		recordArg(node, info);
		if (inBranch) nested = true;
		if (!node.options) continue;
		for (const option of Object.values(node.options)) {
			if (collectArgs(option.value, info, tags, true)) nested = true;
		}
	}
	return nested;
}

/**
 * Record the arguments this call needs: those outside any branch, and those of the `select` and
 * `plural` branches that `params` selects, picked as intl-messageformat picks them. A message
 * mustn't ask for `{when}` when it sits in a branch that isn't shown.
 */
function collectActiveArgs(
	nodes: AstNode[],
	locale: string | undefined,
	params: Record<string, unknown> | undefined,
	info: ArgInfo
): void {
	for (const node of nodes) {
		if (node.type === LITERAL || typeof node.value !== 'string') continue;
		if (node.type === TAG) {
			collectActiveArgs(node.children ?? [], locale, params, info);
			continue;
		}
		recordArg(node, info);
		if (!node.options) continue;
		const raw = params?.[node.value];
		if (node.type === SELECT) {
			const key = raw === undefined ? '' : String(raw);
			const branch =
				(Object.hasOwn(node.options, key) ? node.options[key] : undefined) ?? node.options.other;
			if (branch) collectActiveArgs(branch.value, locale, params, info);
		} else if (node.type === PLURAL) {
			const num = raw === undefined ? 0 : Number(raw);
			const exactKey = `=${raw === undefined ? 0 : raw}`;
			let branch = Object.hasOwn(node.options, exactKey) ? node.options[exactKey] : undefined;
			if (!branch) {
				const rule = formatters
					.getPluralRules(locale, { type: node.pluralType ?? 'cardinal' })
					.select(num - (node.offset || 0));
				branch =
					(Object.hasOwn(node.options, rule) ? node.options[rule] : undefined) ??
					node.options.other;
			}
			if (branch) collectActiveArgs(branch.value, locale, params, info);
		}
	}
}

/** Whether a call lacks an argument. A `null` date counts: Intl would show it as 1970. */
function isMissing(name: string, kind: ArgKind, params: Record<string, unknown> | undefined): boolean {
	const value = params?.[name];
	return value === undefined || (value === null && kind === 'date');
}

function lacksAny(info: ArgInfo, params: Record<string, unknown> | undefined): boolean {
	for (const [name, kind] of info) if (isMissing(name, kind, params)) return true;
	return false;
}

/**
 * Format `message` for `locale`. A missing parameter is reported and replaced by a neutral value,
 * so the rest of the message still renders: `''` for `{x}`, `0` for numbers and plurals, the
 * `other` branch for a select. A date or time has no neutral value: a message missing one is
 * reported and renders `''`, as does a malformed message.
 */
export function formatMessage(
	locale: string,
	message: string,
	params: Record<string, unknown> | undefined,
	context: { key: string }
): string {
	if (!hasSyntax(message, false)) return message;
	const result = format(locale, message, params, context, false);
	return typeof result === 'string'
		? result
		: Array.isArray(result)
			? result.join('')
			: String(result ?? '');
}

/**
 * `formatMessage` for `<T>`: the message's `<tags>` come out as `RichTag`s between its texts. Only
 * tags written in the message do: a parameter's value is always text, whatever it holds.
 */
export function formatRich(
	locale: string,
	message: string,
	params: Record<string, unknown> | undefined,
	context: { key: string }
): RichPart[] {
	if (!hasSyntax(message, true)) return [message];
	const result = format(locale, message, params, context, true);
	// Its tags can't be read (`a <b>bold`, `<a href="…">`): show it as t() does, or else as written.
	if (result === undefined) return [formatMessage(locale, message, params, context) || message];
	return toParts(result);
}

function toParts(result: unknown): RichPart[] {
	return (Array.isArray(result) ? result : [result]).map((part) =>
		part instanceof RichTag ? part : String(part ?? '')
	);
}

/** The formatted message, or `undefined` if it's malformed. */
function format(
	locale: string,
	message: string,
	params: Record<string, unknown> | undefined,
	context: { key: string },
	withTags: boolean
): unknown {
	try {
		const formatter = getFormatter(locale, message, withTags);
		const { all, ast, tags } = analyzeArgs(message, formatter, withTags);
		let info = all;
		// Something is missing, and some arguments sit in branches: see which ones are needed.
		if (ast && lacksAny(all, params)) {
			info = new Map();
			collectActiveArgs(ast, intlLocale(locale), params, info);
		}

		let input: Record<string, unknown> | undefined = params;
		if (info.size > 0) {
			let missing: Record<string, unknown> | null = null;
			let missingDate = false;
			for (const [name, kind] of info) {
				if (!isMissing(name, kind, params)) continue;
				warnOnce(
					'missing-param',
					`${locale}::${context.key}::${name}`,
					`Missing param "${name}" for key "${context.key}" (locale "${locale}").`
				);
				missing ??= { ...params };
				// '' matches no select option, so it takes the `other` branch ICU requires.
				missing[name] = kind === 'number' ? 0 : '';
				if (kind === 'date') missingDate = true;
			}
			// Any value formats to some day ('' is 1970), so there is nothing neutral to show.
			if (missingDate) return '';
			if (missing) input = missing;
		}

		return formatter.format(withTags ? { ...input, ...tags } : input);
	} catch (err) {
		const msg = (err as Error).message ?? '';
		if (msg.startsWith('[svelte-i18n]')) throw err;
		warnOnce(
			'icu-error',
			`${locale}::${context.key}`,
			`Error formatting key "${context.key}" (locale "${locale}"): ${msg}`
		);
		return undefined;
	}
}

export function clearIcuCache(): void {
	formatterCache.clear();
	argInfoCache.clear();
	intlCache.clear();
}
