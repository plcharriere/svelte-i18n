import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { Logger, Plugin, ViteDevServer } from 'vite';
import type { I18nKeyManifest } from './hooks.ts';
import { ALL_KEYS } from './prune.ts';

export interface SvelteI18nPluginOptions {
	/** Route root. Defaults to `src/routes`. */
	routesDir?: string;
	/** Locale source directory — changes trigger dictionary cache reset +
	 * live dict swap for translation strings. Defaults to `src/locales`. */
	localesDir?: string;
	/** Extra aliases for import resolution. The app's `#` subpath imports (`#lib`) and Vite's
	 * aliases are already followed. */
	aliases?: Record<string, string>;
}

export type { I18nKeyManifest } from './hooks.ts';

const MANIFEST_SENTINEL = '@svelte-i18n-manifest-slot';
const MANIFEST_FILE_RE = /[\\/]manifest\.(ts|js|mjs|mts)(\?|$)/;

// The default-clause can't cross a quote or `;`, so a side-effect import (`import './keys';`)
// doesn't swallow the next import's `from`.
const IMPORT_RE = /\bimport\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"\n]+)['"]/g;
// `export { x } from './x'`, `export * from './x'` — barrel files re-exporting components.
const EXPORT_FROM_RE =
	/\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"]/g;
// `import('./Lazy.svelte')`, in a script or in markup (`{#await import(…)}`).
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
// `import.meta.glob(…)`: the scanner doesn't expand globs, so their routes ship everything.
const GLOB_RE = /\bimport\.meta\.glob(?:Eager)?\s*\(/g;
const SCRIPT_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/g;

// `import { t as tr, translator } from …` (after an optional default import) and
// `const { t: tr } = createI18n(…)`: the names a file binds, and what it calls `t`/`translator`.
const IMPORT_NAMES_RE = /\bimport\s*(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\b/g;
const EXPORT_NAMES_RE = /\bexport\s*(?:type\s+)?\{([^}]*)\}/g;
const DESTRUCTURE_RE = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g;
const SPEC_RE = /^\s*(?:type\s+)?([\w$]+)\s*(?:(?:\bas\b|:)\s*([\w$]+))?\s*$/;

const SOURCE_EXTS = ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js', '.mts', '.mjs'];
// Remote functions (`posts.remote.ts`) run on the server, against the full dictionary: the browser
// only gets stubs that call them. Like server loads, they and their imports aren't scanned.
const REMOTE_FILE_RE = /\.remote\.(?:ts|js)$/;

const toPosix = (path: string) => path.replace(/\\/g, '/');
const escapeRe = (s: string) => s.replace(/[$]/g, '\\$');

/** The names `t` and `translator` go by in the app: their own, plus every alias a file gives them. */
type Names = { t: Set<string>; translator: Set<string> };

/**
 * Each `[imported, local]` pair a file's import lists and object destructurings declare. Given the
 * file's readings (see `readings`), so a comment between the braces doesn't hide a name.
 */
function* bindings(texts: string[]): Generator<[string, string]> {
	for (const text of texts) {
		for (const re of [IMPORT_NAMES_RE, DESTRUCTURE_RE]) {
			for (const m of text.matchAll(re)) {
				for (const spec of m[1].split(',')) {
					const b = SPEC_RE.exec(spec);
					if (b) yield [b[1], b[2] ?? b[1]];
				}
			}
		}
	}
}

/** What a file calls `t` and `translator`: import aliases, renamed destructurings, and the names
 *  a barrel re-exports them under (`export { t as tr } from './i18n'`). */
function extractAliases(texts: string[]): { t: string[]; translator: string[] } {
	const t = new Set<string>();
	const translator = new Set<string>();
	const add = (name: string, local: string) => {
		if (name === 't') t.add(local);
		else if (name === 'translator') translator.add(local);
	};
	for (const [name, local] of bindings(texts)) add(name, local);
	for (const text of texts) {
		for (const m of text.matchAll(EXPORT_NAMES_RE)) {
			for (const spec of m[1].split(',')) {
				const b = SPEC_RE.exec(spec);
				if (b) add(b[1], b[2] ?? b[1]);
			}
		}
	}
	return { t: [...t], translator: [...translator] };
}

function sameList(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
	if (a.size !== b.size) return false;
	for (const v of a) if (!b.has(v)) return false;
	return true;
}

type KeyArg =
	| { kind: 'key'; key: string }
	| { kind: 'prefix'; prefix: string }
	| { kind: 'dynamic' };

const skipSpace = (src: string, i: number) => {
	while (i < src.length && /\s/.test(src[i])) i++;
	return i;
};

/**
 * What the first argument of the call whose `(` is at `open` says about its key: a literal
 * (`'a.b'`, `"a.b"`, `` `a.b` ``), a static prefix (`` `errors.${code}` ``, `'errors.' + code`), or
 * an expression the scanner can't see into (`key`, `ok ? 'a' : 'b'`). `undefined` when it isn't a
 * translation call (`t()`, `t({…})`, `t(0.5)`).
 */
function keyArg(src: string, open: number): KeyArg | undefined {
	const start = skipSpace(src, open + 1);
	const c = src[start];
	if (c === undefined || c === ')' || c === '{' || /[\d.]/.test(c)) return undefined;
	if (c === '`') {
		const close = src.indexOf('`', start + 1);
		const interpolation = src.indexOf('${', start + 1);
		if (interpolation !== -1 && (close === -1 || interpolation < close)) {
			const head = src.slice(start + 1, interpolation);
			return head && !head.includes('\n') ? { kind: 'prefix', prefix: head } : { kind: 'dynamic' };
		}
	}
	if (c === "'" || c === '"' || c === '`') {
		const end = src.indexOf(c, start + 1);
		if (end === -1) return undefined;
		const body = src.slice(start + 1, end);
		if (body.includes('\n')) return undefined;
		const after = skipSpace(src, end + 1);
		const next = src[after];
		// A TypeScript assertion on the literal (`t('a.b' as Key)`) doesn't change the key.
		if (next === ',' || next === ')' || /^(?:as|satisfies)\s/.test(src.slice(after, after + 10))) {
			return body ? { kind: 'key', key: body } : undefined;
		}
		if (next === '+') return body ? { kind: 'prefix', prefix: body } : { kind: 'dynamic' };
	}
	return { kind: 'dynamic' };
}

// Comments, for spotting dynamic calls only (a key named in a comment still ships). Strings are
// matched first and kept, so `' // '` or `'http://x'` in one isn't a comment; a `//` or `/*`
// elsewhere must start a line or follow a delimiter, so `http://x` in markup text isn't either.
const COMMENT_RE =
	/('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|<!--[\s\S]*?-->|(^|[\s;{}()])(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/gm;
const blank = (s: string) => s.replace(/[^\n]/g, ' ');
const blankComments = (src: string) =>
	src.replace(COMMENT_RE, (m, str?: string, lead?: string, comment?: string) =>
		str ? m : comment !== undefined ? lead + blank(comment) : blank(m)
	);

/**
 * A source as written and with its comments blanked, to look for imports and bound names in both.
 * As written, a comment between an import's braces hides the import (`Card, // don't remove`);
 * blanked, a `//` the comment pattern misreads could hide one instead. Following both only ever
 * adds files and names, which errs on the side of shipping keys.
 */
function readings(src: string): string[] {
	const uncommented = blankComments(src);
	return uncommented === src ? [src] : [src, uncommented];
}

type Dynamic = { line: number; call: string };
type ScanResult = { keys: Set<string>; dynamic: Dynamic[] };

/**
 * The keys a file's t() calls use: literal keys, prefixes as `prefix*`, and the dynamic calls.
 * `texts` is the file's `readings`.
 */
function scanKeys(texts: string[], names: Names): ScanResult {
	// The source without its comments has the same length and line breaks, so an index tells
	// whether a call is commented out.
	const src = texts[0];
	const uncommented = texts[texts.length - 1];
	// The names this file binds (imports, destructures), and the translators it creates.
	const bound = new Set<string>();
	for (const [, local] of bindings(texts)) bound.add(local);
	const tNames = new Set(names.t);
	const translators = [...names.translator].map(escapeRe).join('|');
	const created = new RegExp(`\\b(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*(?:[\\w$]+\\s*\\.\\s*)?(?:${translators})\\s*\\(`, 'g');
	for (const m of src.matchAll(created)) {
		tNames.add(m[1]);
		bound.add(m[1]);
	}
	const lineOf = (index: number) => src.slice(0, index).split('\n').length;
	const keys = new Set<string>();
	const dynamic: Dynamic[] = [];
	// Not after an apostrophe: "don't (ever)" in markup text isn't a call to `t`, and no call
	// follows a closing quote in code.
	const calls = new RegExp(`(?<![\\w$'’])(${[...tNames].map(escapeRe).join('|')})\\s*\\(`, 'g');
	for (const m of src.matchAll(calls)) {
		const name = m[1];
		const member = src[m.index - 1] === '.';
		// `x.t(…)`: an i18n instance. Aliases are plain names, so `x.tr(…)` is something else.
		if (member && name !== 't') continue;
		if (!member && /\bfunction\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) {
			continue; // a declaration, not a call
		}
		const arg = keyArg(src, m.index + m[0].length - 1);
		if (!arg) continue;
		if (arg.kind === 'key') keys.add(arg.key);
		else if (arg.kind === 'prefix') keys.add(arg.prefix + '*');
		// A direct call counts as dynamic only where the file binds the name (imports or
		// destructures it): elsewhere `t` is some other function. Not in comments.
		else if ((member || bound.has(name)) && uncommented[m.index] === src[m.index]) {
			const end = src.indexOf(')', m.index);
			dynamic.push({ line: lineOf(m.index), call: src.slice(m.index, end === -1 ? m.index + 40 : end + 1) });
		}
	}
	for (const m of src.matchAll(GLOB_RE)) {
		if (uncommented[m.index] === src[m.index]) {
			dynamic.push({ line: lineOf(m.index), call: 'import.meta.glob(…)' });
		}
	}
	return { keys, dynamic };
}

// Route files whose t() calls run in the browser for a page: the page, every layout above it
// (including `@` layout resets), every error boundary above it (SvelteKit renders the nearest
// `+error.svelte` with the failing route's data, i.e. its pruned dictionary), and their universal
// loads (`translator()`). Server loads aren't scanned: they translate against the full dictionary.
const PAGE_COMPONENT_RE = /^\+page(?:@.*)?\.svelte$/;
const PAGE_FILE_RE = /^\+page(?:@.*)?\.svelte$|^\+page\.(?:ts|js)$/;
const LAYOUT_FILE_RE = /^\+layout(?:@.*)?\.svelte$|^\+layout\.(?:ts|js)$|^\+error\.svelte$/;

type Alias = { find: string | RegExp; replacement: string };

/**
 * Aliases from Vite's resolved config: SvelteKit puts every (deprecated) `alias` entry there, as
 * strings or (for `'$c/*'`-style entries) patterns. Aliases into node_modules (`$app`…) are
 * skipped: the scanner only follows the app's own sources.
 */
const aliasRank = ({ find }: Alias) => (typeof find === 'string' ? find.length : -1);
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The `#` subpath imports in the app's package.json (`"#lib/*": "./src/lib/*"`), where SvelteKit 3
 * apps declare `#lib`. A key without `*` matches only itself; a `*` matches the rest.
 */
function subpathImports(root: string): Alias[] {
	let imports: unknown;
	try {
		imports = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).imports;
	} catch {
		return [];
	}
	if (!imports || typeof imports !== 'object') return [];
	const out: Alias[] = [];
	for (const [key, value] of Object.entries(imports)) {
		const target = importTarget(value);
		if (!key.startsWith('#') || !target?.startsWith('./')) continue;
		const [head, tail = ''] = key.split('*');
		const rest = key.includes('*') ? '(.+)' : '';
		out.push({
			find: new RegExp(`^${escapeRegExp(head)}${rest}${escapeRegExp(tail)}$`),
			replacement: target.replace(/\$/g, '$$$$').replace('*', '$1')
		});
	}
	return out;
}

/** A subpath import's target: a path, or conditions (`{ "default": … }`), whose first path wins. */
function importTarget(value: unknown): string | undefined {
	if (typeof value === 'string') return value;
	if (!value || typeof value !== 'object') return undefined;
	for (const [key, condition] of Object.entries(value)) {
		if (key === 'types') continue;
		const target = importTarget(condition);
		if (target) return target;
	}
	return undefined;
}

function viteAliases(alias: unknown): Alias[] {
	const out: Alias[] = [];
	for (const { find, replacement } of Array.isArray(alias) ? alias : []) {
		if (typeof replacement !== 'string') continue;
		if (typeof find !== 'string' && !(find instanceof RegExp)) continue;
		if (replacement.includes('node_modules') || replacement.includes('.svelte-kit')) continue;
		out.push({ find, replacement });
	}
	return out;
}

export function svelteI18n(opts: SvelteI18nPluginOptions = {}): Plugin {
	const routesDir = opts.routesDir ?? 'src/routes';
	const localesDir = opts.localesDir ?? 'src/locales';
	let root = process.cwd();
	let localesAbs = '';
	let aliases: Alias[] = [];
	let manifest: I18nKeyManifest = { routes: {} };
	let server: ViteDevServer | undefined;
	let logger: Pick<Logger, 'warn'> = { warn: (msg) => console.warn(msg) };
	const manifestModuleIds = new Set<string>();

	// Compared as POSIX paths: Vite hands `handleHotUpdate` normalized (forward-slash) paths, while
	// `path.resolve` and the watcher give native ones on Windows.
	const isLocaleFile = (file: string) => {
		const f = toPosix(file);
		return f === localesAbs || f.startsWith(localesAbs + '/');
	};

	// Cached across dev updates: each file's source (its `readings`), imports and aliases, its
	// resolved edges, and its scan. Cleared after production builds so sources aren't kept in memory.
	type Source = { texts: string[]; imports: string[]; aliases: { t: string[]; translator: string[] } };
	const sources = new Map<string, Source>();
	const edges = new Map<string, string[]>();
	const scans = new Map<string, ScanResult>();
	const resolved = new Map<string, string | undefined>();
	let entries = new Map<string, string[]>();
	let reachable = new Set<string>();
	let names: Names = { t: new Set(['t']), translator: new Set(['translator']) };
	// Dynamic calls already reported, so a dev server reports each once, not on every rebuild.
	const reported = new Set<string>();

	function source(file: string): Source {
		let cached = sources.get(file);
		if (cached) return cached;
		let src = '';
		try {
			src = readFileSync(file, 'utf8');
		} catch {
			// unreadable: no keys, no imports
		}
		const texts = readings(src);
		// Static imports live in a component's scripts; `import()` can also sit in its markup.
		const component = file.endsWith('.svelte');
		const imports = new Set<string>();
		for (const text of texts) {
			const scripts = component
				? [...text.matchAll(SCRIPT_RE)].map((m) => m[1]).join('\n')
				: text;
			for (const m of scripts.matchAll(IMPORT_RE)) imports.add(m[1]);
			for (const m of scripts.matchAll(EXPORT_FROM_RE)) imports.add(m[1]);
		}
		for (const m of src.matchAll(DYNAMIC_IMPORT_RE)) imports.add(m[1]);
		cached = { texts, imports: [...imports], aliases: extractAliases(texts) };
		sources.set(file, cached);
		return cached;
	}

	/** Drop what was read of a file: its source, its resolved imports and its scan. */
	function forget(file: string): void {
		sources.delete(file);
		edges.delete(file);
		scans.delete(file);
	}

	function importsOf(file: string): string[] {
		let out = edges.get(file);
		if (!out) {
			out = [];
			for (const spec of source(file).imports) {
				const target = resolveImport(file, spec);
				if (target && !REMOTE_FILE_RE.test(target) && !isLocaleFile(target)) out.push(target);
			}
			edges.set(file, out);
		}
		return out;
	}

	function scan(file: string): ScanResult {
		let result = scans.get(file);
		if (!result) {
			result = scanKeys(source(file).texts, names);
			scans.set(file, result);
		}
		return result;
	}

	function isFile(path: string): boolean {
		try {
			return statSync(path).isFile();
		} catch {
			return false;
		}
	}

	function resolveWithExts(base: string): string | undefined {
		if (isFile(base)) return base;
		// TypeScript-style specifiers: `./util.js` / `$lib/x.svelte.js` naming a `.ts` source.
		if (/\.m?js$/.test(base)) {
			const ts = base.replace(/(\.m?)js$/, '$1ts');
			if (isFile(ts)) return ts;
		}
		for (const ext of SOURCE_EXTS) {
			if (isFile(base + ext)) return base + ext;
		}
		for (const ext of SOURCE_EXTS) {
			const index = join(base, 'index' + ext);
			if (isFile(index)) return index;
		}
		return undefined;
	}

	function resolveImport(from: string, spec: string): string | undefined {
		// Relative specifiers depend on the importing directory; the rest don't.
		const cacheKey = spec.startsWith('.') ? `${dirname(from)}\u0000${spec}` : spec;
		if (resolved.has(cacheKey)) return resolved.get(cacheKey);
		let target: string | undefined;
		if (spec.startsWith('.')) {
			target = resolveWithExts(resolve(dirname(from), spec));
		} else if (spec.startsWith('/')) {
			// Vite treats `/src/x` as project-root-relative first.
			target = resolveWithExts(resolve(root, '.' + spec)) ?? resolveWithExts(spec);
		} else {
			for (const { find, replacement } of aliases) {
				if (typeof find === 'string') {
					if (spec === find) target = resolveWithExts(resolve(root, replacement));
					else if (spec.startsWith(find + '/')) {
						target = resolveWithExts(resolve(root, replacement, spec.slice(find.length + 1)));
					} else continue;
				} else if (find.test(spec)) {
					target = resolveWithExts(resolve(root, spec.replace(find, replacement)));
				} else continue;
				break;
			}
		}
		resolved.set(cacheKey, target);
		return target;
	}

	function reportDynamic(file: string, calls: Dynamic[]): void {
		for (const { line, call } of calls) {
			const where = `${toPosix(relative(root, file))}:${line}`;
			if (reported.has(`${where} ${call}`)) continue;
			reported.add(`${where} ${call}`);
			logger.warn(
				call.startsWith('import.meta.glob')
					? `[svelte-i18n] ${where}: the scanner doesn't follow ${call}, so routes that ` +
							`render it ship full dictionaries.`
					: `[svelte-i18n] ${where}: ${call} uses a key the scanner can't read, so routes ` +
							`that render it ship full dictionaries. Use literal keys, or a static prefix ` +
							`like t(\`errors.\${code}\`), which ships just that subtree.`
			);
		}
	}

	function routeIdFromDir(dir: string, routesAbs: string): string {
		const rel = relative(routesAbs, dir).replace(/\\/g, '/');
		return rel === '' ? '/' : '/' + rel;
	}

	function walkRoutes(dir: string, out: string[]): void {
		const names = readDir(dir);
		for (const name of names) {
			const full = join(dir, name);
			if (isDirectory(full)) walkRoutes(full, out);
		}
		if (names.some((name) => PAGE_COMPONENT_RE.test(name))) out.push(dir);
	}

	function isDirectory(path: string): boolean {
		try {
			return statSync(path).isDirectory();
		} catch {
			return false; // broken symlink, permission error…
		}
	}

	function readDir(dir: string): string[] {
		try {
			return readdirSync(dir);
		} catch {
			return [];
		}
	}

	const filesIn = (dir: string, re: RegExp) =>
		readDir(dir)
			.filter((name) => re.test(name))
			.map((name) => join(dir, name));

	function scanRouteEntries(): Map<string, string[]> {
		const routesAbs = resolve(root, routesDir);
		const next = new Map<string, string[]>();
		if (!existsSync(routesAbs)) return next;
		const pageDirs: string[] = [];
		walkRoutes(routesAbs, pageDirs);
		for (const dir of pageDirs) {
			const files = filesIn(dir, PAGE_FILE_RE);
			for (let cur = dir; ; cur = dirname(cur)) {
				files.push(...filesIn(cur, LAYOUT_FILE_RE));
				if (cur === routesAbs || cur.length < routesAbs.length) break;
			}
			next.set(routeIdFromDir(dir, routesAbs), files);
		}
		return next;
	}

	function rebuildManifest(): void {
		if (entries.size === 0) {
			reachable = new Set();
			sources.clear();
			edges.clear();
			scans.clear();
			manifest = { routes: {} };
			return;
		}
		// The names `t` and `translator` go by anywhere the routes reach: an alias given in one
		// file (`export const { t: translate } = createI18n(…)`) is called in others.
		const nextReachable = new Set<string>();
		const visit = (file: string): void => {
			if (nextReachable.has(file)) return;
			nextReachable.add(file);
			for (const next of importsOf(file)) visit(next);
		};
		for (const files of entries.values()) files.forEach(visit);
		reachable = nextReachable;
		// A file no route reaches any more isn't followed for changes, so what was read of it
		// could go stale: forget it, and read it again if it comes back.
		for (const file of sources.keys()) {
			if (!reachable.has(file)) forget(file);
		}

		const nextNames: Names = { t: new Set(['t']), translator: new Set(['translator']) };
		for (const file of reachable) {
			const { t, translator } = source(file).aliases;
			for (const a of t) nextNames.t.add(a);
			for (const a of translator) nextNames.translator.add(a);
		}
		if (!sameSet(names.t, nextNames.t) || !sameSet(names.translator, nextNames.translator)) {
			names = nextNames;
			scans.clear();
		}

		const routes: Record<string, string[]> = {};
		for (const [id, files] of entries) {
			const keys = new Set<string>();
			const seen = new Set<string>();
			const collect = (file: string): void => {
				if (seen.has(file)) return;
				seen.add(file);
				const { keys: own, dynamic } = scan(file);
				for (const k of own) keys.add(k);
				if (dynamic.length > 0) {
					keys.add(ALL_KEYS);
					reportDynamic(file, dynamic);
				}
				for (const next of importsOf(file)) collect(next);
			};
			files.forEach(collect);
			routes[id] = keys.has(ALL_KEYS) ? [ALL_KEYS] : [...keys].sort();
		}
		manifest = { routes };
	}

	function build(): void {
		sources.clear();
		edges.clear();
		scans.clear();
		resolved.clear();
		names = { t: new Set(['t']), translator: new Set(['translator']) };
		entries = scanRouteEntries();
		rebuildManifest();
		// In production builds (`buildStart` without a dev server), release the cached sources.
		if (!server) {
			sources.clear();
			edges.clear();
			scans.clear();
			resolved.clear();
		}
	}

	function isIgnoredWatchFile(file: string): boolean {
		if (!/\.(svelte|ts|js|mts|mjs)$/.test(file)) return true;
		if (isLocaleFile(file)) return true;
		const posix = toPosix(file);
		return posix.includes('/node_modules/') || posix.includes('/.svelte-kit/');
	}

	/** Have the server run the new manifest: SvelteKit's SSR runner reloads it, and what imports
	 *  it, on the next request. */
	async function reloadManifest(): Promise<void> {
		const ssr = server?.environments.ssr;
		if (!ssr) return;
		for (const id of manifestModuleIds) {
			const mod = ssr.moduleGraph.getModuleById(id);
			if (mod) await ssr.reloadModule(mod);
		}
	}

	return {
		name: 'svelte-i18n',

		configResolved(config) {
			root = config.root;
			if (config.logger) logger = config.logger;
			localesAbs = toPosix(resolve(root, localesDir));
			// Longest string alias first, so `$lib/server` wins over `$lib`; patterns after, in order.
			// The sort is stable: your own aliases win over Vite's for the same name.
			aliases = [
				...Object.entries(opts.aliases ?? {}).map(([find, replacement]) => ({ find, replacement })),
				...viteAliases(config.resolve?.alias),
				...subpathImports(root)
			].sort((a, b) => aliasRank(b) - aliasRank(a));
		},

		buildStart() {
			build();
		},

		configureServer(devServer) {
			server = devServer;
			build();
			const watcher = devServer.watcher;

			const notifyIfChanged = async (before: string) => {
				// Only when the key sets actually changed: reloading the manifest re-runs hooks.server.ts
				// (and the `init` hook) on the next request.
				if (JSON.stringify(manifest) !== before) {
					await reloadManifest();
					// The browser holds the old pruned subset; have it refetch page data so a key
					// newly used by an edited component isn't blank until the next navigation.
					devServer.ws.send({ type: 'custom', event: 'svelte-i18n:manifest-changed' });
				}
			};

			const onChange = async (file: string) => {
				if (isIgnoredWatchFile(file)) return;
				const abs = resolve(root, file);
				// Editing a file no route reaches (e.g. +page.server.ts, tests) cannot change the manifest.
				if (!reachable.has(abs)) return;
				const prevSource = sources.get(abs);
				const prevScan = scans.get(abs);
				forget(abs);
				const nextSource = source(abs);
				// Most edits touch markup/logic without changing imports, aliases, or t() keys.
				if (
					prevSource &&
					prevScan &&
					sameList(prevSource.imports, nextSource.imports) &&
					sameList(prevSource.aliases.t, nextSource.aliases.t) &&
					sameList(prevSource.aliases.translator, nextSource.aliases.translator)
				) {
					const nextScan = scan(abs);
					if (
						sameSet(prevScan.keys, nextScan.keys) &&
						(prevScan.dynamic.length > 0) === (nextScan.dynamic.length > 0)
					) {
						if (nextScan.dynamic.length > 0) reportDynamic(abs, nextScan.dynamic);
						return;
					}
				}
				const before = JSON.stringify(manifest);
				rebuildManifest();
				await notifyIfChanged(before);
			};

			const onAddOrUnlink = async (file: string) => {
				if (isIgnoredWatchFile(file)) return;
				const abs = resolve(root, file);
				const before = JSON.stringify(manifest);
				sources.delete(abs);
				scans.delete(abs);
				edges.clear();
				resolved.clear();
				entries = scanRouteEntries();
				rebuildManifest();
				await notifyIfChanged(before);
			};

			watcher.on('add', onAddOrUnlink);
			watcher.on('change', onChange);
			watcher.on('unlink', onAddOrUnlink);
		},

		transform(code, id) {
			if (!MANIFEST_FILE_RE.test(id)) return undefined;
			if (!code.includes(MANIFEST_SENTINEL)) return undefined;
			manifestModuleIds.add(id);
			return {
				code: `export const manifest = ${JSON.stringify(manifest)};\n`,
				map: null
			};
		},

		// A locale file changed: the server reloads it through Vite as usual, and the browser,
		// instead of reloading the page, refetches its page data and with it the new dictionaries.
		hotUpdate({ file }) {
			if (this.environment.name !== 'client' || !isLocaleFile(file)) return undefined;
			this.environment.hot.send({ type: 'custom', event: 'svelte-i18n:locale-changed' });
			return [];
		}
	};
}
