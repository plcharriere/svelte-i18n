import IntlMessageFormat from 'intl-messageformat';
import { warn } from './warnings.ts';

type ArgInfo = Map<string, ArgKind>;

type ArgKind =
	| { type: 'variable' }
	| { type: 'plural' | 'selectordinal' | 'number' }
	| { type: 'select'; options: string[] };

// Bounded LRU caches: a long-lived server rendering per-tenant or CMS-driven messages would
// otherwise keep every message string it ever formatted. Map iteration order is insertion
// order, so re-inserting on hit keeps the oldest entry first for eviction.
const MAX_CACHE_ENTRIES = 5000;
const formatterCache = new Map<string, IntlMessageFormat>();
const argInfoCache = new Map<string, ArgInfo>();

function cacheGet<V>(cache: Map<string, V>, key: string): V | undefined {
	const value = cache.get(key);
	if (value !== undefined) {
		cache.delete(key);
		cache.set(key, value);
	}
	return value;
}

function cacheSet<V>(cache: Map<string, V>, key: string, value: V): void {
	cache.set(key, value);
	if (cache.size > MAX_CACHE_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
}

function getFormatter(locale: string, message: string): IntlMessageFormat {
	const key = `${locale}\u0000${message}`;
	let formatter = cacheGet(formatterCache, key);
	if (!formatter) {
		formatter = new IntlMessageFormat(message, locale, undefined, {
			ignoreTag: true
		});
		cacheSet(formatterCache, key, formatter);
	}
	return formatter;
}

function collectArgInfo(message: string, formatter: IntlMessageFormat): ArgInfo {
	const cached = cacheGet(argInfoCache, message);
	if (cached) return cached;
	const info: ArgInfo = new Map();
	const ast = formatter.getAst();
	if (Array.isArray(ast)) walkAst(ast as unknown[], info);
	cacheSet(argInfoCache, message, info);
	return info;
}

function walkAst(nodes: unknown[], info: ArgInfo): void {
	for (const node of nodes) {
		if (!node || typeof node !== 'object') continue;
		const n = node as Record<string, unknown>;
		const type = n.type;
		const value = n.value as string | undefined;
		if (type === 1 && value) {
			if (!info.has(value)) info.set(value, { type: 'variable' });
		} else if (type === 2 && value) {
			info.set(value, { type: 'number' });
		} else if (type === 6 && value) {
			info.set(value, { type: 'plural' });
			const options = n.options as Record<string, { value: unknown[] }> | undefined;
			if (options) {
				for (const opt of Object.values(options)) {
					if (opt && Array.isArray(opt.value)) walkAst(opt.value, info);
				}
			}
		} else if (type === 5 && value) {
			const options = n.options as Record<string, { value: unknown[] }> | undefined;
			const optKeys = options ? Object.keys(options) : [];
			info.set(value, { type: 'select', options: optKeys });
			if (options) {
				for (const opt of Object.values(options)) {
					if (opt && Array.isArray(opt.value)) walkAst(opt.value, info);
				}
			}
		}
	}
}

export function formatMessage(
	locale: string,
	message: string,
	params: Record<string, unknown> | undefined,
	context: { key: string }
): string {
	try {
		const formatter = getFormatter(locale, message);
		const info = collectArgInfo(message, formatter);

		let input: Record<string, unknown> | undefined = params;
		if (info.size > 0) {
			let missing: Record<string, unknown> | null = null;
			for (const [name, kind] of info) {
				if (params && params[name] !== undefined) continue;
				warn(
					'missing-param',
					`Missing param "${name}" for key "${context.key}" (locale "${locale}").`
				);
				if (!missing) missing = params ? { ...params } : {};
				if (kind.type === 'select') {
					missing[name] = kind.options[0] ?? '';
				} else if (
					kind.type === 'plural' ||
					kind.type === 'selectordinal' ||
					kind.type === 'number'
				) {
					missing[name] = 0;
				} else {
					missing[name] = '';
				}
			}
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
		warn(
			'icu-error',
			`Error formatting key "${context.key}" (locale "${locale}"): ${msg}`
		);
		return '';
	}
}

/** @internal exported for tests */
export function icuCacheSizes(): { formatters: number; argInfo: number } {
	return { formatters: formatterCache.size, argInfo: argInfoCache.size };
}

export function clearIcuCache(): void {
	formatterCache.clear();
	argInfoCache.clear();
}
