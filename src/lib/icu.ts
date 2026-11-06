import IntlMessageFormat from 'intl-messageformat';
import { intlLocale } from './intl-locale.ts';
import { warnOnce } from './warnings.ts';

type Cache = Map<string, IntlMessageFormat>;
type ArgKind = 'variable' | 'number' | 'date' | 'select';
type ArgInfo = Map<string, ArgKind>;

// Element types of the ICU AST (`TYPE` in @formatjs/icu-messageformat-parser, which
// intl-messageformat doesn't re-export). Tags (8) never appear: messages compile with `ignoreTag`.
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
	options?: Record<string, { value: AstNode[] }>;
};

const formatterCache: Map<string, Cache> = new Map();
const argInfoCache: Map<string, ArgInfo> = new Map();

function compile(locale: string, message: string | AstNode[]): IntlMessageFormat {
	return new IntlMessageFormat(
		message as ConstructorParameters<typeof IntlMessageFormat>[0],
		intlLocale(locale),
		undefined,
		{ ignoreTag: true }
	);
}

function getFormatter(locale: string, message: string): IntlMessageFormat {
	let perLocale = formatterCache.get(locale);
	if (!perLocale) {
		perLocale = new Map();
		formatterCache.set(locale, perLocale);
	}
	let formatter = perLocale.get(message);
	if (!formatter) {
		formatter = compile(locale, message);
		perLocale.set(message, formatter);
	}
	return formatter;
}

function collectArgInfo(message: string, formatter: IntlMessageFormat): ArgInfo {
	const cached = argInfoCache.get(message);
	if (cached) return cached;
	const info: ArgInfo = new Map();
	walkAst(formatter.getAst() as unknown as AstNode[], info);
	argInfoCache.set(message, info);
	return info;
}

function walkAst(nodes: AstNode[], info: ArgInfo): void {
	for (const node of nodes) {
		if (node.type === LITERAL || typeof node.value !== 'string') continue;
		const name = node.value;
		switch (node.type) {
			case ARGUMENT:
				// A plain `{x}` doesn't override a typed use of the same name elsewhere.
				if (!info.has(name)) info.set(name, 'variable');
				break;
			case NUMBER:
			case PLURAL:
				info.set(name, 'number');
				break;
			case DATE:
			case TIME:
				info.set(name, 'date');
				break;
			case SELECT:
				info.set(name, 'select');
				break;
		}
		if (node.options) {
			for (const option of Object.values(node.options)) walkAst(option.value, info);
		}
	}
}

/** The AST with the given date/time arguments turned into plain `{x}` ones. */
function withPlainArguments(nodes: AstNode[], names: Set<string>): AstNode[] {
	return nodes.map((node) => {
		if ((node.type === DATE || node.type === TIME) && names.has(node.value!)) {
			return { ...node, type: ARGUMENT, style: null };
		}
		if (!node.options) return node;
		const options: Record<string, { value: AstNode[] }> = {};
		for (const [key, option] of Object.entries(node.options)) {
			options[key] = { ...option, value: withPlainArguments(option.value, names) };
		}
		return { ...node, options };
	});
}

/**
 * A missing date/time argument has no neutral value (every Date formats to some day), so it
 * renders empty like a missing `{x}`: the message is recompiled with those arguments as plain ones.
 * Only on the error path; cached per message and set of missing names.
 */
function withoutDates(
	locale: string,
	message: string,
	formatter: IntlMessageFormat,
	names: Set<string>
): IntlMessageFormat {
	const perLocale = formatterCache.get(locale)!;
	const cacheKey = `${message}\u0000${[...names].sort().join('\u0000')}`;
	let fallback = perLocale.get(cacheKey);
	if (!fallback) {
		fallback = compile(locale, withPlainArguments(formatter.getAst() as unknown as AstNode[], names));
		perLocale.set(cacheKey, fallback);
	}
	return fallback;
}

// No `{`/`}` placeholders and no `''` escape: ICU would return the text unchanged (a lone `'` is
// literal there), so skip compiling and caching a formatter for it.
const ICU_SYNTAX_RE = /[{}]|''/;

/**
 * Format `message` for `locale`. A missing parameter is reported and replaced by a neutral value,
 * so the rest of the message still renders: `''` for `{x}` and dates/times, `0` for numbers and
 * plurals, the `other` branch for a select. A malformed message is reported and renders `''`.
 */
export function formatMessage(
	locale: string,
	message: string,
	params: Record<string, unknown> | undefined,
	context: { key: string }
): string {
	if (!ICU_SYNTAX_RE.test(message)) return message;
	try {
		let formatter = getFormatter(locale, message);
		const info = collectArgInfo(message, formatter);

		let input: Record<string, unknown> | undefined = params;
		if (info.size > 0) {
			let missing: Record<string, unknown> | null = null;
			let missingDates: Set<string> | null = null;
			for (const [name, kind] of info) {
				if (params && params[name] !== undefined) continue;
				warnOnce(
					'missing-param',
					`${locale}::${context.key}::${name}`,
					`Missing param "${name}" for key "${context.key}" (locale "${locale}").`
				);
				missing ??= { ...params };
				// '' matches no select option, so it takes the `other` branch ICU requires.
				missing[name] = kind === 'number' ? 0 : '';
				if (kind === 'date') (missingDates ??= new Set()).add(name);
			}
			if (missing) input = missing;
			if (missingDates) formatter = withoutDates(locale, message, formatter, missingDates);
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
}
