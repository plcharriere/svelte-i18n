import IntlMessageFormat, { type Formatters } from 'intl-messageformat';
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
	options?: Record<string, { value: AstNode[] }>;
};

const formatterCache: Map<string, Cache> = new Map();
const argInfoCache: Map<string, ArgInfo> = new Map();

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
const formatters: Formatters = {
	// intl-messageformat types these options itself, slightly wider than TypeScript's `Intl` ones.
	getNumberFormat: shared('n', (...args: Parameters<Formatters['getNumberFormat']>) =>
		new Intl.NumberFormat(...(args as ConstructorParameters<typeof Intl.NumberFormat>))
	),
	getDateTimeFormat: shared('d', (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) =>
		new Intl.DateTimeFormat(...args)
	),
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
		formatter = new IntlMessageFormat(message, intlLocale(locale), undefined, {
			ignoreTag: true,
			formatters
		});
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
		if (node.type === NUMBER || node.type === PLURAL) info.set(name, 'number');
		else if (node.type === DATE || node.type === TIME) info.set(name, 'date');
		else if (node.type === SELECT) info.set(name, 'select');
		// A plain `{x}` doesn't override a typed use of the same name elsewhere.
		else if (!info.has(name)) info.set(name, 'variable');
		if (node.options) {
			for (const option of Object.values(node.options)) walkAst(option.value, info);
		}
	}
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
		const info = collectArgInfo(message, formatter);

		let input: Record<string, unknown> | undefined = params;
		if (info.size > 0) {
			let missing: Record<string, unknown> | null = null;
			let missingDate = false;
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
