// What the Vite plugin reads in one source file: its imports, the names it gives `t`, `translator`
// and `T`, and the keys their calls and tags use. Pure functions over the text, no parser: whatever they
// can't read must come out as `dynamic` (the route then ships every key), never as nothing.

type Range = [start: number, end: number];

const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);
const isWord = (c: string | undefined) => c !== undefined && /[\w$]/.test(c);

// --- Code, text and comments ---------------------------------------------------------------------

// Words a regular expression can follow, a component's `{#if` and `{@html` included.
const REGEX_KEYWORD_RE =
	/(?:^|[^\w$.])(?:return|typeof|case|delete|void|throw|new|else|do|await|if|[#@]\w+)$/;
const CLOSE_BLOCK_RE = /^\{\/(?:if|each|await|key|snippet)\s*\}/;
// Lowercase and a whole name: `<StyledCard>` and `<style-switcher>` are elements like others.
const OPEN_BLOCK_RE = /<(script|style)(?=[\s>])(?:"[^"]*"|'[^']*'|[^'">])*>/y;

/**
 * Tell comments, and text (string contents, and a component's markup outside `{…}`), from code.
 * Regular expression literals are recognized by what precedes them, as syntax highlighters do.
 * `blocks` gives, for each `{` of a component's markup, the `}` that closes it.
 */
function classify(
	src: string,
	component: boolean
): { comments: Range[]; text: Range[]; blocks: Map<number, number> } {
	const comments: Range[] = [];
	const text: Range[] = [];
	const blocks = new Map<number, number>();
	const n = src.length;

	/** Read code from `i` to `until`, or, with `braced`, to the `}` that closes it. */
	function code(i: number, until: number, braced: boolean): number {
		let depth = 0;
		const first = i;
		while (i < until) {
			const c = src[i];
			if (c === '/' && src[i + 1] === '/') {
				const eol = src.indexOf('\n', i);
				const end = eol === -1 || eol > until ? until : eol;
				comments.push([i, end]);
				i = end;
			} else if (c === '/' && src[i + 1] === '*') {
				const close = src.indexOf('*/', i + 2);
				const end = close === -1 || close > until ? until : close + 2;
				comments.push([i, end]);
				i = end;
			} else if (c === '/') {
				const end = regexEnd(first, i, until);
				if (end) text.push([i + 1, end - 1]);
				i = end ?? i + 1;
			} else if (c === "'" || c === '"') {
				let end = i + 1;
				while (end < until && src[end] !== c && src[end] !== '\n') end += src[end] === '\\' ? 2 : 1;
				text.push([i + 1, Math.min(end, until)]);
				i = end + 1;
			} else if (c === '`') {
				i = template(i + 1, until);
			} else {
				if (braced && c === '{') depth++;
				if (braced && c === '}' && depth-- === 0) return i;
				i++;
			}
		}
		return until;
	}

	/** Read a template literal from after its backtick: text, with code in each `${…}`. */
	function template(i: number, until: number): number {
		let start = i;
		while (i < until && src[i] !== '`') {
			if (src[i] === '$' && src[i + 1] === '{') {
				text.push([start, i]);
				i = start = code(i + 2, until, true) + 1;
			} else i += src[i] === '\\' ? 2 : 1;
		}
		text.push([Math.min(start, until), Math.min(i, until)]);
		return i + 1;
	}

	/** Where the regular expression starting at `i` ends, or `undefined` when the `/` divides. */
	function regexEnd(first: number, i: number, until: number): number | undefined {
		let before = i - 1;
		while (before >= first && isSpace(src[before])) before--;
		const c = before >= first ? src[before] : undefined;
		// After a value, it divides: `i++ / n`, `w! / h` (but not in `!/re/`).
		if ((c === '+' || c === '-') && src[before - 1] === c) return undefined;
		if (c === '!' && before > first && /[\w$)\]]/.test(src[before - 1])) return undefined;
		if (c !== undefined && /[\w$)\]}'"`]/.test(c) && !(c === ')' && closesCondition(first, before))) {
			if (!isWord(c) || !REGEX_KEYWORD_RE.test(src.slice(Math.max(first, before - 12), before + 1))) {
				return undefined;
			}
		}
		let inClass = false;
		for (let j = i + 1; j < until && src[j] !== '\n'; j++) {
			if (src[j] === '\\') j++;
			else if (src[j] === '[') inClass = true;
			else if (src[j] === ']') inClass = false;
			else if (src[j] === '/' && !inClass) return j + 1;
		}
		return undefined;
	}

	/** Whether the `)` at `i` closes an `if (…)`, `while (…)` or `for (…)`: a statement follows. Not
	 *  in `{#if (a) / 2}`, where the parentheses are the expression's own. */
	function closesCondition(first: number, i: number): boolean {
		let depth = 0;
		for (; i >= first; i--) {
			if (src[i] === ')') depth++;
			else if (src[i] === '(' && --depth === 0) break;
		}
		const head = src.slice(Math.max(first, i - 20), Math.max(first, i));
		return /(?:^|[^\w$.#])(?:if|while|for|with)\s*$/.test(head) && !/:else\s+if\s*$/.test(head);
	}

	if (!component) {
		code(0, n, false);
		return { comments, text, blocks };
	}
	let i = 0;
	let start = 0;
	const markupUntil = (end: number) => {
		if (end > start) text.push([start, end]);
	};
	while (i < n) {
		if (src.startsWith('<!--', i)) {
			markupUntil(i);
			const close = src.indexOf('-->', i + 4);
			const end = close === -1 ? n : close + 3;
			comments.push([i, end]);
			i = start = end;
		} else if (src[i] === '<') {
			OPEN_BLOCK_RE.lastIndex = i;
			const open = OPEN_BLOCK_RE.exec(src);
			if (!open) {
				i++;
				continue;
			}
			const from = OPEN_BLOCK_RE.lastIndex;
			const close = src.indexOf('</' + open[1], from);
			const end = close === -1 ? n : close;
			if (open[1] === 'script') {
				markupUntil(from);
				code(from, end, false);
				start = end;
			}
			i = Math.max(end, from);
		} else if (src[i] === '{' && CLOSE_BLOCK_RE.test(src.slice(i, i + 12))) {
			i += 2; // not a regular expression
		} else if (src[i] === '{') {
			// Its braces stay code: nothing reads from one `{…}` into the next.
			markupUntil(i);
			const close = code(i + 1, n, true);
			blocks.set(i, close);
			i = start = close + 1;
		} else i++;
	}
	markupUntil(n);
	return { comments, text, blocks };
}

/** `src` with `ranges` replaced by spaces: same length, same line breaks. */
function blank(src: string, ranges: Range[]): string {
	let out = '';
	let copied = 0;
	for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
		if (end <= copied) continue;
		const from = Math.max(start, copied);
		out += src.slice(copied, from) + src.slice(from, end).replace(/[^\n]/g, ' ');
		copied = end;
	}
	return copied === 0 ? src : out + src.slice(copied);
}

// --- Reading a file ------------------------------------------------------------------------------

/** A name a file binds to another one: `import { t as tr }` binds `tr` to `t`. */
export type Binding = {
	from: string;
	to: string;
	/** What the name comes from: `import`, an object's property (`const { t } = i18n`), another name of
	 *  the file (`const tr = t`), or, for the names other files see, an `export` list. */
	origin: 'import' | 'property' | 'name' | 'export';
	/** The module an `import` names. */
	module?: string;
	/** `import type { … }`: no component. */
	typeOnly?: boolean;
	/** The object a `t` is read from: `s` in `const tr = s.t`, unless the file imports it. */
	owner?: string;
};

export type Source = {
	/** As written, and with its comments blanked. Looking in both errs on the side of finding more:
	 *  a comment can hide an import (`Card, // don't remove`), and so could a misread one. */
	texts: [src: string, uncommented: string];
	/** Only its code: comments, string contents and markup text are blanked too. */
	code: string;
	imports: string[];
	bindings: Binding[];
	/** In a component, where each `{` of its markup is closed. `undefined` in a script file. */
	blocks?: Map<number, number>;
};

// The default-clause can't cross a quote or `;`, so a side-effect import (`import './keys';`)
// doesn't swallow the next import's `from`.
const IMPORT_RE = /\bimport\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"\n]+)['"]/g;
// `export { x } from './x'`, `export * from './x'`: barrel files re-exporting components.
const EXPORT_FROM_RE =
	/\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"]/g;
// `import('./Lazy.svelte')`, in a script or in markup (`{#await import(…)}`).
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*[,)]/g;
const SCRIPT_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/g;

const IMPORT_NAMES_RE =
	/\bimport\s*(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\b(?:\s*['"]([^'"\n]+)['"])?/g;
const EXPORT_NAMES_RE = /\bexport\s*(?:type\s+)?\{([^}]*)\}/g;
const DESTRUCTURE_RE = /\b(?:const|let|var)\s*\{([^}]*)\}\s*(?::[^=]+)?=/g;
const SPEC_RE = /^\s*(?:type\s+)?([\w$]+)\s*(?:(?:\bas\b|:)\s*([\w$]+))?\s*(?:=[^=].*)?$/s;
// `const tr = t;`, `const translate = i18n.t;`
const ASSIGN_RE =
	/\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*(?:([\w$]+)\s*\.\s*)?([\w$]+)[^\S\n]*(?=[;,}\n]|$)/g;

// `export const i18n = createI18n(…)`: an instance, whose `.t` is the translation function.
const INSTANCE_RE = /\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*createI18n\s*[<(]/g;
const INSTANCE = 'createI18n()';

export function readSource(src: string, component: boolean): Source {
	const { comments, text, blocks } = classify(src, component);
	const uncommented = blank(src, comments);
	const texts: Source['texts'] = [src, uncommented];
	const imports = new Set<string>();
	const bindings = new Map<string, Binding>();
	const bind = (from: string, to: string, origin: Binding['origin'], more: Partial<Binding> = {}) => {
		const binding = { from, to, origin, ...more };
		bindings.set(JSON.stringify(binding), binding);
	};
	for (const t of texts) {
		// Static imports live in a component's scripts; `import()` can also sit in its markup.
		const scripts = component ? [...t.matchAll(SCRIPT_RE)].map((m) => m[1]).join('\n') : t;
		for (const m of scripts.matchAll(IMPORT_RE)) imports.add(m[1]);
		for (const m of scripts.matchAll(EXPORT_FROM_RE)) imports.add(m[1]);
		for (const m of t.matchAll(DYNAMIC_IMPORT_RE)) imports.add(m[1]);
		for (const m of t.matchAll(IMPORT_NAMES_RE)) {
			const typeOnly = /^import\s*type\b/.test(m[0]);
			for (const [from, to, type] of specifiers(m[1])) {
				bind(from, to, 'import', { module: m[2], typeOnly: typeOnly || type });
			}
		}
		for (const m of t.matchAll(EXPORT_NAMES_RE)) {
			for (const [from, to] of specifiers(m[1])) bind(from, to, 'export');
		}
		for (const m of t.matchAll(DESTRUCTURE_RE)) {
			for (const [from, to] of specifiers(m[1])) bind(from, to, 'property');
		}
	}
	for (const m of uncommented.matchAll(ASSIGN_RE)) {
		if (m[2] === undefined) bind(m[3], m[1], 'name');
		else if (m[3] === 't') {
			const imported = new RegExp(`\\bimport\\b[^;'"]*(?<![\\w$])${escapeRe(m[2])}(?![\\w$])[^;'"]*\\bfrom\\b`);
			bind(m[3], m[1], 'property', imported.test(uncommented) ? {} : { owner: m[2] });
		} else if (m[3] === 'translator' || m[3] === 'T') bind(m[3], m[1], 'property');
	}
	for (const m of uncommented.matchAll(INSTANCE_RE)) bind(INSTANCE, m[1], 'name');
	return {
		texts,
		code: blank(src, [...comments, ...text]),
		imports: [...imports],
		bindings: [...bindings.values()],
		blocks: component ? blocks : undefined
	};
}

function* specifiers(list: string): Generator<[from: string, to: string, typeOnly: boolean]> {
	for (const spec of list.split(',')) {
		const m = SPEC_RE.exec(spec);
		if (m) yield [m[1], m[2] ?? m[1], /^\s*type\s+[\w$]/.test(spec)];
	}
}

// --- Names ---------------------------------------------------------------------------------------

/** The names `t`, `translator` and `T` go by in the app: their own, plus every alias a file gives them. */
export type Names = Record<'t' | 'translator' | 'T' | 'instance', Set<string>>;

/** Follow aliases across files, however they chain (`t` → `translate` in one, → `tr` in another). */
export function collectNames(sources: Iterable<Source>): Names {
	const names: Names = {
		t: new Set(['t']),
		translator: new Set(['translator']),
		T: new Set(['T']),
		instance: new Set([INSTANCE])
	};
	const bindings = [...sources].flatMap((s) => s.bindings);
	const all = Object.values(names);
	const count = () => all.reduce((n, set) => n + set.size, 0);
	for (let size = 0; size !== count(); ) {
		size = count();
		for (const { from, to } of bindings) for (const set of all) if (set.has(from)) set.add(to);
	}
	for (const set of all) set.delete('default'); // `t as default`: reported where it's exported
	return names;
}

// --- Keys ----------------------------------------------------------------------------------------

export type Dynamic = { line: number; what: string; kind: 'key' | 'value' | 'import' };
export type ScanResult = {
	keys: Set<string>;
	/** The ones among them that a `<T>` shows. */
	tagged: Set<string>;
	dynamic: Dynamic[];
};

const escapeRe = (s: string) => s.replace(/[$()]/g, '\\$&');
const oneOf = (names: Iterable<string>) => [...names].map(escapeRe).join('|');

/**
 * The keys the expression at `start`…`end` can name: literals (`'a.b'`), prefixes as `prefix*`
 * (`` `errors.${code}` ``, `'errors.' + code`), and both sides of a ternary. `undefined` when it
 * can name others (`key`).
 */
function keysOf(src: string, code: string, start: number, end: number): string[] | undefined {
	while (start < end && isSpace(src[start])) start++;
	while (end > start && isSpace(src[end - 1])) end--;
	if (src[start] === '(' && closing(code, start, end) === end - 1) {
		return keysOf(src, code, start + 1, end - 1);
	}
	// A ternary's `?`: not `?.` nor `??`. Its `:` is the one not taken by a nested ternary.
	let question = -1;
	for (let i = start, depth = 0, nested = 0; i < end; i++) {
		const c = code[i];
		if ('([{'.includes(c)) depth++;
		else if (')]}'.includes(c)) depth--;
		else if (depth > 0) continue;
		else if (c === '?' && (code[i + 1] === '?' || code[i + 1] === '.')) i++;
		else if (c === '?' && question === -1) question = i;
		else if (c === '?') nested++;
		else if (c === ':' && question !== -1 && nested-- === 0) {
			const yes = keysOf(src, code, question + 1, i);
			const no = keysOf(src, code, i + 1, end);
			return yes && no && [...yes, ...no];
		}
	}
	const quote = src[start];
	if (quote !== "'" && quote !== '"' && quote !== '`') return undefined;
	const close = code.indexOf(quote, start + 1);
	if (close === -1 || close >= end) return undefined;
	const interpolation = quote === '`' ? code.indexOf('${', start + 1) : -1;
	if (interpolation !== -1 && interpolation < end) {
		const head = src.slice(start + 1, interpolation);
		return head && !head.includes('\n') ? [head + '*'] : undefined;
	}
	const literal = src.slice(start + 1, close);
	if (!literal || literal.includes('\n')) return undefined;
	const rest = code.slice(close + 1, end).trim();
	// A TypeScript assertion on the literal (`t('a.b' as Key)`) doesn't change the key.
	if (rest === '' || /^(?:as|satisfies)\s/.test(rest)) return [literal];
	return rest.startsWith('+') ? [literal + '*'] : undefined;
}

// What ends an attribute's value without quotes, as Svelte reads it: `<T key=cart.title/>`.
const UNQUOTED_END_RE = /^(?:[\s"'=<>`]|\/>)/;

/**
 * The keys that the `key` of a `<T …>` can name, from after the tag's name: as `keysOf()` gives them,
 * or `null` when it has none. A `{...spread}` can hold a key, or replace one given before it.
 */
function keyAttribute(
	src: string,
	code: string,
	blocks: Map<number, number>,
	i: number
): string[] | undefined | null {
	let keys: string[] | undefined | null = null;
	while (i < src.length && src[i] !== '>') {
		if (src[i] === '{') {
			const close = blocks.get(i) ?? src.length;
			const inner = src.slice(i + 1, close).trim();
			if (inner.startsWith('...') || inner === 'key') keys = undefined;
			i = close + 1;
			continue;
		}
		const name = /^[^\s=>{"'/]+/.exec(src.slice(i, i + 100))?.[0];
		i += name?.length ?? 1;
		const equals = name && /^\s*=\s*/.exec(src.slice(i, i + 100))?.[0];
		if (!equals) continue;
		i += equals.length;
		const quote = src[i] === '"' || src[i] === "'" ? src[i] : undefined;
		const start = quote ? i + 1 : i;
		let block: Range | undefined;
		const ends = quote ? (at: number) => src[at] === quote : (at: number) => UNQUOTED_END_RE.test(src.slice(at, at + 2));
		for (i = start; i < src.length && !ends(i); i++) {
			if (src[i] !== '{') continue;
			const close = blocks.get(i) ?? src.length;
			block ??= [i, close];
			i = close;
		}
		if (name === 'key') {
			if (!block) keys = i > start ? [src.slice(start, i)] : undefined;
			else if (block[0] === start && block[1] === i - 1) keys = keysOf(src, code, start + 1, i - 1);
			else keys = block[0] > start ? [src.slice(start, block[0]) + '*'] : undefined;
		}
		if (quote) i++;
	}
	return keys;
}

/** The index of the bracket that closes the one at `open`, or `end`. */
function closing(code: string, open: number, end: number): number {
	for (let i = open, depth = 0; i < end; i++) {
		if ('([{'.includes(code[i])) depth++;
		else if (')]}'.includes(code[i]) && --depth === 0) return i;
	}
	return end;
}

/** The end of the first argument of the call whose `(` is at `open`. */
function firstArgEnd(code: string, open: number): number {
	const end = closing(code, open, code.length);
	for (let i = open + 1, depth = 0; i < end; i++) {
		if ('([{'.includes(code[i])) depth++;
		else if (')]}'.includes(code[i])) depth--;
		else if (code[i] === ',' && depth === 0) return i;
	}
	return end;
}

// Statements that name `t` without using it, blanked before looking for other uses.
const DECLARATIONS = [
	/\bimport\b[^;('"]*?\bfrom\b/g,
	EXPORT_NAMES_RE,
	DESTRUCTURE_RE,
	ASSIGN_RE,
	/\b(?:const|let|var)\s+[\w$]+\s*(?::[^=;]+)?=/g,
	// Arrow function parameters. Not a call's: `a ? f(t) : row => …`.
	/(?:(?<![\w$])|(?<=\basync))\([^()]*\)\s*(?::[^=(){}]+)?=>/g,
	/\bfunction\b[^(]*\([^()]*\)/g
];

/**
 * `code` without the bodies of functions that take a parameter called `name`: there it's theirs,
 * such as the progress Svelte gives a transition's `css: (t) => …`. When where a body ends isn't
 * certain, it ends early: what's left is still looked at.
 */
function withoutShadowed(code: string, name: string): string {
	const param = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*(?:[,):=?]|$)`);
	const functions =
		/(?:(?:(?<![\w$])|(?<=\basync))\(([^()]*)\)|(?<![\w$.])([\w$]+))\s*(?::[^=(){},;]+)?=>|\bfunction\b[^(]*\(([^()]*)\)[^{;]*(?=\{)/g;
	let out = code;
	for (const m of code.matchAll(functions)) {
		if (!param.test(m[1] ?? m[2] ?? m[3] ?? '')) continue;
		const start = m.index + m[0].length;
		const first = start + /^\s*/.exec(code.slice(start))![0].length;
		let end = first;
		if (code[first] === '{') end = closing(code, first, code.length) + 1;
		else {
			for (let depth = 0; end < code.length; end++) {
				if ('([{'.includes(code[end])) depth++;
				else if (')]}'.includes(code[end]) && depth-- === 0) break;
				else if (depth === 0 && ',;\n'.includes(code[end])) break;
			}
		}
		out = out.slice(0, m.index) + code.slice(m.index, end).replace(/[^\n]/g, ' ') + out.slice(end);
	}
	return out;
}

/**
 * The keys a file's `t()` calls and `<T>` tags use, and what can't be read: a key that isn't a literal,
 * a `t` handed to something else (`keys.map(t)`, `menu(t)`, `{t}` as a prop), a module that isn't named
 * literally. `isForeign` tells the modules of other packages: a `T` from one is another component.
 */
export function scanKeys(
	{ texts: [src, uncommented], code, bindings, blocks }: Source,
	names: Names,
	isLocalePath: (path: string) => boolean,
	isForeign: (module: string) => boolean = () => false
): ScanResult {
	const keys = new Set<string>();
	const tagged = new Set<string>();
	const dynamic: Dynamic[] = [];
	const seen = new Set<number>();
	const unreadable = (at: number, kind: Dynamic['kind'], what: string) => {
		if (seen.has(at)) return;
		seen.add(at);
		dynamic.push({ line: src.slice(0, at).split('\n').length, what: what.replace(/\s+/g, ' '), kind });
	};
	const isCode = (at: number) => code[at] === src[at];

	const tNames = new Set(names.t);
	// Names this file binds to anything, and those among them that stand for a translation function: a
	// `t` that comes from nowhere here (a parameter, a global) is whatever its caller gives it.
	const bound = new Set(bindings.map((b) => b.to));
	const known = new Set<string>();
	for (const { from, to, origin, module, typeOnly, owner } of bindings) {
		if (owner !== undefined && !names.instance.has(owner)) continue; // the `t` of something else
		const component = names.T.has(from) && !typeOnly && !(module !== undefined && isForeign(module));
		const translates = names.t.has(from) || names.translator.has(from) || component;
		if (translates && (origin === 'import' || origin === 'property')) known.add(to);
		if (translates && origin === 'export' && to === 'default') {
			unreadable(uncommented.search(/\bas\s+default\b/), 'value', `${from} as default`);
		}
	}
	for (let size = -1; size !== known.size; ) {
		size = known.size;
		for (const { from, to, origin } of bindings) {
			if (origin === 'name' && known.has(from)) known.add(to);
		}
	}

	// `const tr = translator(await parent())`: `tr` is a `t`. A translator used on the spot
	// (`translator(data)('a.b')`, `return translator(data)`) can't be followed.
	const assigned = new RegExp(
		`\\b(?:const|let|var)\\s+([\\w$]+)\\s*(?::[^=;]+)?=\\s*(?:await\\s+)?(?:[\\w$]+\\s*\\.\\s*)?(${oneOf(names.translator)})\\s*\\(`,
		'g'
	);
	const followed = new Set<number>();
	for (const m of code.matchAll(assigned)) {
		tNames.add(m[1]);
		bound.add(m[1]);
		if (known.has(m[2])) known.add(m[1]);
		const open = m.index + m[0].length - 1;
		followed.add(open);
		// `const title = translator(data)('a.b')`: what's assigned is the text.
		const after = /\S/.exec(code.slice(closing(code, open, code.length) + 1))?.[0];
		if (after === '(') unreadable(m.index, 'value', src.slice(m.index, open + 1) + '…)');
	}
	for (const m of code.matchAll(new RegExp(`(?<![\\w$])(${oneOf(names.translator)})\\s*\\(`, 'g'))) {
		const declared = /\bfunction\s*$/.test(code.slice(Math.max(0, m.index - 12), m.index));
		if (!followed.has(m.index + m[0].length - 1) && !declared && bound.has(m[1])) {
			unreadable(m.index, 'value', m[1] + '(…)');
		}
	}

	// Not after an apostrophe: "don't (ever)" in markup text isn't a call to `t`, and no call
	// follows a closing quote in code.
	const calls = new RegExp(
		`(?<![\\w$'’])(${oneOf(tNames)})\\s*(?:\\?\\.\\s*)?(?:<[^<>()]*>\\s*)?\\(`,
		'g'
	);
	for (const m of src.matchAll(calls)) {
		const name = m[1];
		const member = src[m.index - 1] === '.';
		// `x.t(…)`: an i18n instance. Aliases are plain names, so `x.tr(…)` is something else.
		if (member && name !== 't') continue;
		if (!member && /\b(?:function|as)\s*$/.test(code.slice(Math.max(0, m.index - 12), m.index))) {
			continue; // a declaration, or `{#each tags as t (t.id)}`
		}
		const open = m.index + m[0].length - 1;
		// Not translation calls: `t()`, `t({…})`, `t(0.5)`.
		if (/^\s*(?:[){]|\.?\d|$)/.test((isCode(m.index) ? code : src).slice(open + 1, open + 200))) continue;
		if (!isCode(m.index)) {
			// In a comment or a text, or in code misread as one: a literal key still ships, and in a
			// text any other still counts (but not in prose: "press t (or T)").
			const literal = /^\s*(['"`])([^'"`$\n]+)\1\s*[,)]/.exec(src.slice(open + 1, open + 300));
			if (literal) keys.add(literal[2]);
			else if (m[0].length === name.length + 1 && uncommented[m.index] === src[m.index] && bound.has(name)) {
				unreadable(m.index, 'key', src.slice(m.index, open + 1) + '…)');
			}
			continue;
		}
		const found = keysOf(src, code, open + 1, firstArgEnd(code, open));
		if (found) for (const key of found) keys.add(key);
		// A direct call counts as unreadable only where the file binds the name (imports or
		// destructures it): elsewhere `t` is some other function.
		else if (member || bound.has(name)) {
			unreadable(m.index, 'key', src.slice(m.index, closing(code, open, code.length) + 1));
		}
	}

	// `<T key="cart.title">`, in a component's markup (in its script, `<T>` is TypeScript's).
	const tags = new RegExp(`<((?:[\\w$]+\\.)*)(${oneOf(names.T)})(?=[\\s/>])`, 'g');
	for (const m of blocks ? uncommented.matchAll(tags) : []) {
		if (isCode(m.index)) continue;
		const owner = m[1].slice(0, -1);
		if (owner && m[2] !== 'T') continue; // `<x.Rich>`: aliases are plain names
		const found = keyAttribute(src, code, blocks!, m.index + m[0].length);
		for (const key of found ?? []) {
			keys.add(key);
			tagged.add(key);
		}
		if (!found && (owner ? names.instance.has(owner) : known.has(m[2]))) {
			unreadable(m.index, 'key', `${m[0]} …>`);
		}
	}

	// A `t` that isn't called here goes somewhere the scanner can't follow.
	let uses = code;
	for (const name of known) uses = withoutShadowed(uses, name);
	for (const re of DECLARATIONS) uses = uses.replace(re, (m) => m.replace(/[^\n]/g, ' '));
	const CALLED_RE = /^\s*(?:\?\.\s*)?(?:<[^<>()]*>\s*)?\(/;
	if (known.size > 0) {
		for (const m of uses.matchAll(new RegExp(`(?<![\\w$.])(${oneOf(known)})(?![\\w$])`, 'g'))) {
			const after = uses.slice(m.index + m[1].length, m.index + m[1].length + 200);
			const before = uses.slice(Math.max(0, m.index - 20), m.index);
			if (CALLED_RE.test(after)) continue; // read above
			const handedOn = /^\s*\??\.\s*(?:bind|call|apply)\b/.test(after);
			if (!handedOn && /^\s*(?:\??\.|\[|=)/.test(after)) continue; // another `t`: `t.id`, `t =>`
			if (/^\s*:/.test(after) && /[{,]\s*$/.test(before)) continue; // an object's key
			if (/\b(?:typeof|as|function)\s+$/.test(before)) continue; // a type, `{#each tags as t}`
			unreadable(m.index, 'value', m[1]);
		}
	}
	for (const m of uses.matchAll(new RegExp(`(?<![\\w$.])(?:${oneOf(names.instance)})\\s*\\??\\.\\s*[tT](?![\\w$])`, 'g'))) {
		if (!CALLED_RE.test(uses.slice(m.index + m[0].length, m.index + m[0].length + 200))) {
			unreadable(m.index, 'value', m[0]);
		}
	}

	// `import.meta.glob(…)` isn't expanded, nor is an `import()` whose module isn't a literal.
	for (const m of code.matchAll(/\bimport\.meta\.glob(?:Eager)?\s*\(/g)) {
		unreadable(m.index, 'import', 'import.meta.glob(…)');
	}
	for (const m of code.matchAll(/\bimport\s*\(/g)) {
		const open = m.index + m[0].length - 1;
		const arg = uncommented.slice(open + 1, firstArgEnd(code, open)).trim();
		if (/^(['"])[^'"\n]+\1$/.test(arg)) continue;
		// `import(`./locales/${code}.ts`)`: a locale loader.
		if (isLocalePath(/^['"`]([^'"`$]*)/.exec(arg)?.[1] ?? '')) continue;
		unreadable(m.index, 'import', `import(${arg})`);
	}
	return { keys, tagged, dynamic };
}

// --- Calls that run once -------------------------------------------------------------------------

export type OnceCall = {
	line: number;
	/** Run when the file loads, for every visitor, or when a component is created. */
	scope: 'module' | 'component';
};

// Code before a `{` that opens an object, a pattern of `let { … } =`, a template's `${…}` or the body of
// an arrow function. Any other opens the body of another function, a class or a block.
const OBJECT_RE = /(?:[=(,[:?&|$]|=>|\.\.\.|\b(?:return|default|let|const|var))$/;
// These call the function they're given at once: `DAYS.map((days) => ({ label: t('…', { days }) }))`.
const AT_ONCE_RE = /\.(?:map|flatMap|forEach|reduce)\s*(?:<[^()]*>)?$/;
// Svelte runs what these are given again when the language changes.
const REACTIVE_RE = /\$(?:derived|effect|inspect)(?:\.\w+)?\s*(?:<[^()]*>)?$/;
// Code after the `)` that closes a function's parameters: their defaults run with it.
const AFTER_PARAMS_RE = /^\s*(?:=>|\{|:[^;=]*(?:=>|\{))/;
const STATEMENT_RE = /^\s*(?:export|import|const|let|var|function|class|type|interface|if|for|await)\b/;

/** Whether what's at `at` runs along with the code around it, from `first`: not in a function, whatever
 *  runs that one. When that isn't certain, it's taken for a function's. */
function runsOnce(code: string, first: number, at: number): boolean {
	let depth = 0;
	let nested = 0;
	// Past a `,`, a `;` or the start of a statement, an arrow before it isn't about this one.
	let apart = false;
	let inArrow = false;
	for (let i = at - 1; i >= first; i--) {
		const c = code[i];
		if (')]}'.includes(c)) depth++;
		else if ('([{'.includes(c) && depth > 0) depth--;
		else if ('([{'.includes(c)) {
			const before = code.slice(Math.max(first, i - 80), i).trimEnd();
			if (c === '{' && !OBJECT_RE.test(before)) return false;
			if (inArrow && !(c === '(' && AT_ONCE_RE.test(before))) return false;
			if (c === '(') {
				if (REACTIVE_RE.test(before)) return false;
				// `$state(t('…'))`: a first value, for something that changes on its own.
				if (nested === 0 && /\$state(?:\.raw)?\s*(?:<[^()]*>)?$/.test(before)) return false;
				const close = closing(code, i, code.length);
				if (AFTER_PARAMS_RE.test(code.slice(close + 1, close + 200))) return false;
			}
			nested++;
			apart = inArrow = false;
		} else if (depth > 0) continue;
		else if (c === ',' || c === ';') apart = true;
		else if (c === '\n' && STATEMENT_RE.test(code.slice(i, i + 40))) apart = true;
		else if (c === '>' && code[i - 1] === '=' && !apart) inArrow = true;
	}
	return !inArrow;
}

/** The `t()` calls that run when their file loads or their component is created, and never again: the
 *  text they give stays in the language of that moment. */
export function onceCalls({ texts: [src], code, bindings, blocks }: Source, names: Names): OnceCall[] {
	const known = new Set<string>();
	for (const { from, to, origin, owner } of bindings) {
		if (owner !== undefined && !names.instance.has(owner)) continue;
		if (names.t.has(from) && (origin === 'import' || origin === 'property')) known.add(to);
	}
	const called = [...(known.size > 0 ? [oneOf(known)] : []), `(?:${oneOf(names.instance)})\\s*\\.\\s*t`];
	const calls = new RegExp(`(?<![\\w$.])(?:${called.join('|')})\\s*(?:<[^<>()]*>\\s*)?\\(`, 'g');
	const scripts: { start: number; end: number; scope: OnceCall['scope'] }[] = [];
	if (!blocks) scripts.push({ start: 0, end: code.length, scope: 'module' });
	else {
		for (const m of src.matchAll(SCRIPT_RE)) {
			const start = m.index + m[0].indexOf('>') + 1;
			const scope = /^<script\b[^>]*\smodule\b/.test(m[0]) ? 'module' : 'component';
			scripts.push({ start, end: m.index + m[0].length - '</script>'.length, scope });
		}
	}
	return scripts.flatMap(({ start, end, scope }) =>
		[...code.slice(start, end).matchAll(calls)]
			.map((m) => start + m.index)
			.filter((at) => runsOnce(code, start, at))
			.map((at) => ({ line: src.slice(0, at).split('\n').length, scope }))
	);
}
