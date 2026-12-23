import IntlMessageFormat, { type Formatters } from 'intl-messageformat';
import { peekCurrentConfig } from './config.ts';
import { intlLocale } from './intl-locale.ts';
import { warnOnce } from './warnings.ts';

type Cache = Map<string, IntlMessageFormat>;
type ArgKind = 'variable' | 'number' | 'date' | 'select';
type ArgInfo = Map<string, ArgKind>;

// Element types of the ICU AST (`TYPE` in @formatjs/icu-messageformat-parser, which
// intl-messageformat doesn't re-export).
const LITERAL = 0;
const ARGUMENT = 1;
const NUMBER = 2;
const DATE = 3;
const TIME = 4;
const SELECT = 5;
const PLURAL = 6; // `plural` and `selectordinal`

type AstNode = {
	type: number;
	value?: string;
	offset?: number;
	pluralType?: 'cardinal' | 'ordinal';
	options?: Record<string, { value: AstNode[] }>;
};

// Every argument of a message, whichever branch it sits in. When some sit inside a `select` or
// `plural` branch, the AST is kept too, to tell which ones a given call actually needs.
type ArgAnalysis = { all: ArgInfo; ast?: AstNode[] };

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

function getFormatter(locale: string, message: string): IntlMessageFormat {
	let perLocale = formatterCache.get(locale);
	if (!perLocale) {
		perLocale = new Map();
		formatterCache.set(locale, perLocale);
	}
	let formatter = perLocale.get(message);
	if (!formatter) {
		const options = { ignoreTag: true, formatters };
		const parsed = new IntlMessageFormat(message, intlLocale(locale), undefined, options);
		// The parser leaves the AST's objects in a form V8 stores as hash tables. A plain copy takes a
		// third of the memory for as long as the message is cached, and formats faster.
		const ast = JSON.parse(JSON.stringify(parsed.getAst())) as ReturnType<typeof parsed.getAst>;
		formatter = new IntlMessageFormat(ast, intlLocale(locale), undefined, options);
		perLocale.set(message, formatter);
	}
	return formatter;
}

function analyzeArgs(message: string, formatter: IntlMessageFormat): ArgAnalysis {
	const cached = argInfoCache.get(message);
	if (cached) return cached;
	const ast = formatter.getAst() as unknown as AstNode[];
	const all: ArgInfo = new Map();
	const analysis: ArgAnalysis = collectArgs(ast, all) ? { all, ast } : { all };
	argInfoCache.set(message, analysis);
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

/** Record every argument under `nodes`. Returns whether some sit inside a branch. */
function collectArgs(nodes: AstNode[], info: ArgInfo, inBranch = false): boolean {
	let nested = false;
	for (const node of nodes) {
		if (node.type === LITERAL || typeof node.value !== 'string') continue;
		recordArg(node, info);
		if (inBranch) nested = true;
		if (!node.options) continue;
		for (const option of Object.values(node.options)) {
			if (collectArgs(option.value, info, true)) nested = true;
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

// No `{`/`}` placeholders and no `''` escape: ICU would return the text unchanged (a lone `'` is
// literal there), so skip compiling and caching a formatter for it.
const ICU_SYNTAX_RE = /[{}]|''/;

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
	if (!ICU_SYNTAX_RE.test(message)) return message;
	try {
		const formatter = getFormatter(locale, message);
		const { all, ast } = analyzeArgs(message, formatter);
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

		const result = formatter.format(input);
		return typeof result === 'string'
			? result
			: Array.isArray(result)
				? result.join('')
				: String(result ?? '');
	} catch (err) {
		const msg = (err as Error).message ?? '';
		if (msg.startsWith('[svelte-i18n]')) throw err;
		warnOnce(
			'icu-error',
			`${locale}::${context.key}`,
			`Error formatting key "${context.key}" (locale "${locale}"): ${msg}`
		);
		return '';
	}
}

export function clearIcuCache(): void {
	formatterCache.clear();
	argInfoCache.clear();
	intlCache.clear();
}
