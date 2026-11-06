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

// `import { t as tr } from …` — calls to `tr('key')` count as t() calls in that file.
const T_ALIAS_RE = /\bimport\s*(?:type\s+)?\{([^}]*)\}\s*from\b/g;
// The default-clause can't cross a quote or `;`, so a side-effect import (`import './keys';`)
// doesn't swallow the next import's `from`.
const IMPORT_RE = /\bimport\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"\n]+)['"]/g;
// `export { x } from './x'`, `export * from './x'` — barrel files re-exporting components.
const EXPORT_FROM_RE =
	/\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"]/g;
// `import('./Lazy.svelte')` — lazily loaded components still render on the route.
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
const SCRIPT_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/g;

const SOURCE_EXTS = ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js', '.mts', '.mjs'];

const toPosix = (path: string) => path.replace(/\\/g, '/');

// `const { t: tr } = createI18n(…)` — destructured under another name.
const T_DESTRUCTURE_RE = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g;
// `const tr = translator(await parent())` (or `i18n.translator(…)`) in a universal load.
const TRANSLATOR_RE = /\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:[\w$]+\s*\.\s*)?translator\s*\(/g;

/**
 * The names `t` is called by in a file, and whether the file binds them itself (imports or
 * destructures them), which tells a translation call from an unrelated function named `t`.
 */
function tNames(src: string): { names: string[]; bound: Set<string> } {
	const names = new Set(['t']);
	const bound = new Set<string>();
	for (const re of [T_ALIAS_RE, T_DESTRUCTURE_RE]) {
		for (const m of src.matchAll(re)) {
			for (const spec of m[1].split(',')) {
				const alias = spec.match(/^\s*t\s*(?:\bas\b|:)\s*([\w$]+)\s*$/);
				if (alias) {
					names.add(alias[1]);
					bound.add(alias[1]);
				} else if (/^\s*t\s*$/.test(spec)) {
					bound.add('t');
				}
			}
		}
	}
	for (const m of src.matchAll(TRANSLATOR_RE)) {
		names.add(m[1]);
		bound.add(m[1]);
	}
	return { names: [...names], bound };
}

/** A call to one of `names` (or a `.t(` member call); group 1 is the name. */
function callRe(names: string[]): RegExp {
	const alt = names.map((n) => n.replace(/[$]/g, '\\$')).join('|');
	return new RegExp(`(?<![\\w$])(${alt})\\s*\\(`, 'g');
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
 * an expression the scanner can't see into (`key`, `cond ? 'a' : 'b'`). `undefined` when it isn't
 * a translation call (`t()`, `t(0.5)`, `t({…})`).
 */
function keyArg(src: string, open: number): KeyArg | undefined {
	const start = skipSpace(src, open + 1);
	const quote = src[start];
	if (quote === "'" || quote === '"' || quote === '`') {
		const end = src.indexOf(quote, start + 1);
		if (end === -1) return undefined;
		let body = src.slice(start + 1, end);
		if (body.includes('\n')) return undefined;
		const interpolation = quote === '`' ? body.indexOf('${') : -1;
		if (interpolation !== -1) body = body.slice(0, interpolation);
		const next = src[skipSpace(src, end + 1)];
		if (interpolation === -1 && (next === ',' || next === ')')) {
			return body ? { kind: 'key', key: body } : undefined;
		}
		if (interpolation !== -1 || next === '+') {
			return body ? { kind: 'prefix', prefix: body } : { kind: 'dynamic' };
		}
		return { kind: 'dynamic' };
	}
	return /[A-Za-z_$]/.test(quote ?? '') ? { kind: 'dynamic' } : undefined;
}

// Comments, for spotting dynamic calls only (a key named in a comment still ships, as before):
// HTML comments, and `//` / `/*` comments that start a line or follow a delimiter, so `'http://x'`
// and `'/api/*'` in strings are left alone.
const COMMENT_RE = /<!--[\s\S]*?-->|(^|[\s;{}()])\/\*[\s\S]*?\*\/|(^|[\s;{}()])\/\/[^\n]*/gm;
const blankComments = (src: string) =>
	src.replace(COMMENT_RE, (m, a = '', b = '') => (a || b) + m.slice((a || b).length).replace(/[^\n]/g, ' '));

type ScanResult = { keys: Set<string>; dynamic: { line: number; call: string }[] };

/** The keys a file's t() calls use: literal keys, prefixes as `prefix*`, and the dynamic calls. */
function scanKeys(src: string): ScanResult {
	const { names, bound } = tNames(src);
	// Same length and line breaks as `src`, so an index tells whether a call is commented out.
	const uncommented = blankComments(src);
	const keys = new Set<string>();
	const dynamic: ScanResult['dynamic'] = [];
	for (const m of src.matchAll(callRe(names))) {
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
			const line = src.slice(0, m.index).split('\n').length;
			const end = src.indexOf(')', m.index);
			dynamic.push({ line, call: src.slice(m.index, end === -1 ? m.index + 40 : end + 1) });
		}
	}
	return { keys, dynamic };
}

// Route files whose t() calls run in the browser for a page: the page, every layout above it
// (including `@` layout resets), every error boundary above it (SvelteKit renders the nearest
// `+error.svelte` with the failing route's data, i.e. its pruned dictionary), and their universal
// loads (`translator()`). Server loads aren't scanned: they translate against the full dictionary.
const PAGE_COMPONENT_RE = /^\+page(?:@[^.]*)?\.svelte$/;
const PAGE_FILE_RE = /^\+page(?:@[^.]*)?\.svelte$|^\+page\.(?:ts|js)$/;
const LAYOUT_FILE_RE = /^\+layout(?:@[^.]*)?\.svelte$|^\+layout\.(?:ts|js)$|^\+error\.svelte$/;

/**
 * String aliases from Vite's resolved config — SvelteKit puts `$lib` (honoring `kit.files.lib`) and
 * every `kit.alias` entry there. Regex finds and aliases into node_modules (`$app`, `$env`…) are
 * skipped: the scanner only follows the app's own sources.
 */
function viteAliases(alias: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	const entries: Array<{ find: unknown; replacement: unknown }> = Array.isArray(alias)
		? alias
		: alias && typeof alias === 'object'
			? Object.entries(alias).map(([find, replacement]) => ({ find, replacement }))
			: [];
	for (const { find, replacement } of entries) {
		if (typeof find !== 'string' || typeof replacement !== 'string') continue;
		if (replacement.includes('node_modules') || replacement.includes('.svelte-kit')) continue;
		out[find] = replacement;
	}
	return out;
}

export function svelteI18n(opts: SvelteI18nPluginOptions = {}): Plugin {
	const routesDir = opts.routesDir ?? 'src/routes';
	const localesDir = opts.localesDir ?? 'src/locales';
	let root = process.cwd();
	let localesAbs = '';
	let aliases: Record<string, string> = {};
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

	type Parsed = ScanResult & { imports: string[] };
	const fileCache = new Map<string, Parsed>();
	// Dynamic calls already reported, so a dev server reports each once, not on every rebuild.
	const reported = new Set<string>();

	function parse(file: string): Parsed {
		const cached = fileCache.get(file);
		if (cached) return cached;
		let src = '';
		try {
			src = readFileSync(file, 'utf8');
		} catch {
			const empty = { keys: new Set<string>(), dynamic: [], imports: [] };
			fileCache.set(file, empty);
			return empty;
		}

		const { keys, dynamic } = scanKeys(src);

		let importSrc = src;
		if (file.endsWith('.svelte')) {
			const chunks: string[] = [];
			for (const m of src.matchAll(SCRIPT_RE)) chunks.push(m[1]);
			importSrc = chunks.join('\n');
		}
		const imports: string[] = [];
		for (const re of [IMPORT_RE, EXPORT_FROM_RE, DYNAMIC_IMPORT_RE]) {
			for (const m of importSrc.matchAll(re)) imports.push(m[1]);
		}

		const result = { keys, dynamic, imports };
		fileCache.set(file, result);
		return result;
	}

	function resolveWithExts(base: string): string | undefined {
		if (existsSync(base) && statSync(base).isFile()) return base;
		// TypeScript-style specifiers: `./util.js` / `$lib/x.svelte.js` naming a `.ts` source.
		if (/\.m?js$/.test(base)) {
			const ts = base.replace(/(\.m?)js$/, '$1ts');
			if (existsSync(ts) && statSync(ts).isFile()) return ts;
		}
		for (const ext of SOURCE_EXTS) {
			const full = base + ext;
			if (existsSync(full) && statSync(full).isFile()) return full;
		}
		for (const ext of SOURCE_EXTS) {
			const full = join(base, 'index' + ext);
			if (existsSync(full) && statSync(full).isFile()) return full;
		}
		return undefined;
	}

	function resolveImport(from: string, spec: string): string | undefined {
		if (spec.startsWith('.')) {
			return resolveWithExts(resolve(dirname(from), spec));
		}
		if (spec.startsWith('/')) {
			// Vite treats `/src/x` as project-root-relative first.
			return resolveWithExts(resolve(root, '.' + spec)) ?? resolveWithExts(spec);
		}
		// Longest alias first, so `$lib/server` wins over `$lib` when both are configured.
		const entries = Object.entries(aliases).sort((a, b) => b[0].length - a[0].length);
		for (const [alias, target] of entries) {
			if (spec === alias) return resolveWithExts(resolve(root, target));
			if (spec.startsWith(alias + '/')) {
				const sub = spec.slice(alias.length + 1);
				return resolveWithExts(resolve(root, target, sub));
			}
		}
		return undefined;
	}

	/** Add the keys used by `entry` and everything it imports to `keys` (`*` for a dynamic call). */
	function collectKeys(entry: string, visited: Set<string>, keys: Set<string>): void {
		if (visited.has(entry)) return;
		visited.add(entry);
		const parsed = parse(entry);
		for (const k of parsed.keys) keys.add(k);
		if (parsed.dynamic.length > 0) {
			keys.add(ALL_KEYS);
			reportDynamic(entry, parsed.dynamic);
		}
		for (const spec of parsed.imports) {
			const resolved = resolveImport(entry, spec);
			if (resolved) collectKeys(resolved, visited, keys);
		}
	}

	function reportDynamic(file: string, calls: ScanResult['dynamic']): void {
		for (const { line, call } of calls) {
			const where = `${toPosix(relative(root, file))}:${line}`;
			if (reported.has(`${where} ${call}`)) continue;
			reported.add(`${where} ${call}`);
			logger.warn(
				`[svelte-i18n] ${where}: ${call} uses a key the scanner can't read, so routes that ` +
					`render it ship full dictionaries. Use literal keys, or a static prefix like ` +
					`t(\`errors.\${code}\`), which ships just that subtree.`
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

	function collectDirKeys(dir: string, re: RegExp, keys: Set<string>): void {
		for (const name of readDir(dir)) {
			if (re.test(name)) collectKeys(join(dir, name), new Set(), keys);
		}
	}

	function build(): void {
		const routesAbs = resolve(root, routesDir);
		if (!existsSync(routesAbs)) {
			manifest = { routes: {} };
			return;
		}
		fileCache.clear();

		const pageDirs: string[] = [];
		walkRoutes(routesAbs, pageDirs);

		const routes: Record<string, string[]> = {};
		for (const dir of pageDirs) {
			const keys = new Set<string>();
			collectDirKeys(dir, PAGE_FILE_RE, keys);
			let cur = dir;
			while (true) {
				collectDirKeys(cur, LAYOUT_FILE_RE, keys);
				if (cur === routesAbs || cur.length < routesAbs.length) break;
				cur = dirname(cur);
			}
			routes[routeIdFromDir(dir, routesAbs)] = keys.has(ALL_KEYS) ? [ALL_KEYS] : [...keys].sort();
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
			aliases = {
				$lib: 'src/lib',
				...viteAliases(config.resolve?.alias),
				...(opts.aliases ?? {})
			};
		},

		buildStart() {
			build();
		},

		configureServer(devServer) {
			server = devServer;
			build();
			const watcher = devServer.watcher;

			const onChange = async (file: string) => {
				if (!/\.(svelte|ts|js|mts|mjs)$/.test(file)) return;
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
				const code = base.replace(/\.(svelte\.)?(ts|js)$/, '');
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
