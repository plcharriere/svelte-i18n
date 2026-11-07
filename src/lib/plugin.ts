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
	/** Vite-style aliases for import resolution. `$lib` is included by default. */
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
const DESTRUCTURE_RE = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g;
const SPEC_RE = /^\s*(?:type\s+)?([\w$]+)\s*(?:(?:\bas\b|:)\s*([\w$]+))?\s*$/;

const SOURCE_EXTS = ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js', '.mts', '.mjs'];

const toPosix = (path: string) => path.replace(/\\/g, '/');
const escapeRe = (s: string) => s.replace(/[$]/g, '\\$');

/** The names `t` and `translator` go by in the app: their own, plus every alias a file gives them. */
type Names = { t: Set<string>; translator: Set<string> };

/** Each `[imported, local]` pair a file's import lists and object destructurings declare. */
function* bindings(src: string): Generator<[string, string]> {
	for (const re of [IMPORT_NAMES_RE, DESTRUCTURE_RE]) {
		for (const m of src.matchAll(re)) {
			for (const spec of m[1].split(',')) {
				const b = SPEC_RE.exec(spec);
				if (b) yield [b[1], b[2] ?? b[1]];
			}
		}
	}
}

function addAliases(src: string, names: Names): void {
	for (const [name, local] of bindings(src)) {
		if (name === 't' || name === 'translator') names[name].add(local);
	}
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
		const next = src[skipSpace(src, end + 1)];
		if (next === ',' || next === ')') return body ? { kind: 'key', key: body } : undefined;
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

type Dynamic = { line: number; call: string };
type ScanResult = { keys: Set<string>; dynamic: Dynamic[] };

/** The keys a file's t() calls use: literal keys, prefixes as `prefix*`, and the dynamic calls. */
function scanKeys(src: string, names: Names): ScanResult {
	// The names this file binds (imports, destructures), and the translators it creates.
	const bound = new Set<string>();
	for (const [, local] of bindings(src)) bound.add(local);
	const tNames = new Set(names.t);
	const translators = [...names.translator].map(escapeRe).join('|');
	const created = new RegExp(`\\b(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*(?:[\\w$]+\\s*\\.\\s*)?(?:${translators})\\s*\\(`, 'g');
	for (const m of src.matchAll(created)) {
		tNames.add(m[1]);
		bound.add(m[1]);
	}
	// Same length and line breaks as `src`, so an index tells whether a call is commented out.
	const uncommented = blankComments(src);
	const lineOf = (index: number) => src.slice(0, index).split('\n').length;
	const keys = new Set<string>();
	const dynamic: Dynamic[] = [];
	const calls = new RegExp(`(?<![\\w$])(${[...tNames].map(escapeRe).join('|')})\\s*\\(`, 'g');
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
 * Aliases from Vite's resolved config: SvelteKit puts `$lib` (honoring `kit.files.lib`) and every
 * `kit.alias` entry there, as strings or (for `'$c/*'`-style entries) patterns. Aliases into
 * node_modules (`$app`, `$env`…) are skipped: the scanner only follows the app's own sources.
 */
const aliasRank = ({ find }: Alias) => (typeof find === 'string' ? find.length : -1);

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

	// Per build: each file's source and import specifiers, its resolved imports, and its scan.
	type Source = { src: string; imports: string[] };
	const sources = new Map<string, Source>();
	const edges = new Map<string, string[]>();
	const scans = new Map<string, ScanResult>();
	const resolved = new Map<string, string | undefined>();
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
		// Static imports live in a component's scripts; `import()` can also sit in its markup.
		const scripts = file.endsWith('.svelte')
			? [...src.matchAll(SCRIPT_RE)].map((m) => m[1]).join('\n')
			: src;
		const imports: string[] = [];
		for (const m of scripts.matchAll(IMPORT_RE)) imports.push(m[1]);
		for (const m of scripts.matchAll(EXPORT_FROM_RE)) imports.push(m[1]);
		for (const m of src.matchAll(DYNAMIC_IMPORT_RE)) imports.push(m[1]);
		cached = { src, imports };
		sources.set(file, cached);
		return cached;
	}

	function importsOf(file: string): string[] {
		let out = edges.get(file);
		if (!out) {
			out = [];
			for (const spec of source(file).imports) {
				const target = resolveImport(file, spec);
				if (target) out.push(target);
			}
			edges.set(file, out);
		}
		return out;
	}

	function scan(file: string): ScanResult {
		let result = scans.get(file);
		if (!result) {
			result = scanKeys(source(file).src, names);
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

	function build(): void {
		const routesAbs = resolve(root, routesDir);
		sources.clear();
		edges.clear();
		scans.clear();
		resolved.clear();
		if (!existsSync(routesAbs)) {
			manifest = { routes: {} };
			return;
		}

		// Each route's entry files: its page files, and the layouts and error pages above it.
		const pageDirs: string[] = [];
		walkRoutes(routesAbs, pageDirs);
		const entries = new Map<string, string[]>();
		for (const dir of pageDirs) {
			const files = filesIn(dir, PAGE_FILE_RE);
			for (let cur = dir; ; cur = dirname(cur)) {
				files.push(...filesIn(cur, LAYOUT_FILE_RE));
				if (cur === routesAbs || cur.length < routesAbs.length) break;
			}
			entries.set(routeIdFromDir(dir, routesAbs), files);
		}

		// The names `t` and `translator` go by anywhere the routes reach: an alias given in one
		// file (`export const { t: translate } = createI18n(…)`) is called in others.
		const reachable = new Set<string>();
		const visit = (file: string): void => {
			if (reachable.has(file)) return;
			reachable.add(file);
			for (const next of importsOf(file)) visit(next);
		};
		for (const files of entries.values()) files.forEach(visit);
		names = { t: new Set(['t']), translator: new Set(['translator']) };
		for (const file of reachable) addAliases(source(file).src, names);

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

	function invalidateWithImporters(rootId: string): void {
		if (!server) return;
		const seen = new Set<string>();
		const walk = (id: string): void => {
			if (seen.has(id)) return;
			seen.add(id);
			const mod = server!.moduleGraph.getModuleById(id);
			if (!mod) return;
			server!.moduleGraph.invalidateModule(mod);
			for (const importer of mod.importers) {
				if (importer.id) walk(importer.id);
			}
		};
		walk(rootId);
	}

	function invalidateManifestModule(): void {
		for (const id of manifestModuleIds) invalidateWithImporters(id);
	}

	function invalidateDictionaryModule(): void {
		for (const manifestId of manifestModuleIds) {
			const [base, query = ''] = manifestId.split('?');
			const dictBase = base.replace(
				/manifest\.(ts|js|mjs|mts)$/,
				(_, ext: string) => `dictionary.${ext}`
			);
			const candidate = query ? `${dictBase}?${query}` : dictBase;
			invalidateWithImporters(candidate);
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
				{ find: '$lib', replacement: 'src/lib' }
			].sort((a, b) => aliasRank(b) - aliasRank(a));
		},

		buildStart() {
			build();
		},

		configureServer(devServer) {
			server = devServer;
			build();
			const watcher = devServer.watcher;

			const onChange = async (file: string) => {
				if (!/\.(svelte|ts|js|mts|mjs|json)$/.test(file)) return;
				const before = JSON.stringify(manifest);
				build();
				// Only when the key sets actually changed: invalidating the manifest's importer chain
				// re-executes hooks.server.ts (and the `init` hook) on the next request.
				if (JSON.stringify(manifest) !== before) {
					invalidateManifestModule();
					// The browser holds the old pruned subset; have it refetch page data so a key
					// newly used by an edited component isn't blank until the next navigation.
					devServer.ws.send({ type: 'custom', event: 'svelte-i18n:manifest-changed' });
				}
				if (!isLocaleFile(file)) return;

				// With importers: a helper under the locales dir (`shared.ts` imported by `en.ts`)
				// must invalidate the locale files that import it, or they keep the stale binding.
				const mods = devServer.moduleGraph.getModulesByFile(file);
				if (mods) {
					for (const m of mods) {
						if (m.id) invalidateWithImporters(m.id);
						else devServer.moduleGraph.invalidateModule(m);
					}
				}
				invalidateDictionaryModule();

				const base = file.split(/[\\/]/).pop() ?? '';
				const code = base.replace(/\.(svelte\.)?(ts|js|json)$/, '');
				let dict: unknown;
				try {
					const mod = await devServer.ssrLoadModule(file);
					dict = (mod as { default?: unknown }).default ?? mod;
				} catch {
					dict = undefined;
				}
				if (dict === undefined) return;
				devServer.ws.send({
					type: 'custom',
					event: 'svelte-i18n:locale-changed',
					data: { code, dict }
				});
			};
			watcher.on('add', onChange);
			watcher.on('change', onChange);
			watcher.on('unlink', onChange);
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

		handleHotUpdate(ctx) {
			if (isLocaleFile(ctx.file)) return [];
			return undefined;
		}
	};
}
