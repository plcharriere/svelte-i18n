import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger, Plugin, ViteDevServer } from 'vite';
import type { I18nKeyManifest } from './hooks.ts';
import { ALL_KEYS } from './prune.ts';
import {
	collectNames,
	readSource,
	scanKeys,
	type Dynamic,
	type Names,
	type ScanResult,
	type Source
} from './scan.ts';

export interface SvelteI18nPluginOptions {
	/** Route root. Defaults to `src/routes`. */
	routesDir?: string;
	/** Locale files directory: editing one refreshes the texts of the open page, and the ones your
	 * config loads are left out of the browser build. Defaults to `src/locales`. */
	localesDir?: string;
	/** Extra aliases for import resolution. The app's `#` subpath imports (`#lib`) and Vite's
	 * aliases are already followed. */
	aliases?: Record<string, string>;
	/**
	 * Keep the full locale files in the browser build. By default they are left out: pages carry the
	 * texts they use, and each `load: () => import('./locales/fr')` of your config would add a public
	 * file with all of them. Set it if browser code calls `loadDictionary()` / `loadChain()`.
	 */
	clientLocales?: boolean;
}

export type { I18nKeyManifest } from './hooks.ts';

const MANIFEST_SENTINEL = '@svelte-i18n-manifest-slot';
const MANIFEST_FILE_RE = /[\\/]manifest\.(ts|js|mjs|mts)(\?|$)/;

const SOURCE_EXTS = ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js', '.mts', '.mjs'];
// Remote functions (`posts.remote.ts`) run on the server, against the full dictionary: the browser
// only gets stubs that call them. Like server loads, they and their imports aren't scanned.
const REMOTE_FILE_RE = /\.remote\.(?:ts|js)$/;

// This library's own files (a checkout that imports them as sources, like its demo): their code
// passes `t` around, and their comments show calls.
const OWN_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_NAME = '@plcharriere/svelte-i18n';

// What the config's locale files are in the browser build (see `clientLocales`).
const NO_LOCALE_ID = '\0svelte-i18n:no-locale';
const NO_LOCALE_ERROR =
	"[svelte-i18n] The browser build leaves the full locale files out, so they can't be loaded there. " +
	'Pass `svelteI18n({ clientLocales: true })` in vite.config to keep them.';

const toPosix = (path: string) => path.replace(/\\/g, '/');

function sameSet(a: Set<string>, b: Set<string>): boolean {
	if (a.size !== b.size) return false;
	for (const v of a) if (!b.has(v)) return false;
	return true;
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

// The conditions a browser build resolves imports with: not `types`, nor `node`.
const CLIENT_CONDITIONS = new Set(['svelte', 'browser', 'module', 'import', 'default', 'development', 'production']);

/** A subpath import's target: a path, or conditions (`{ "default": … }`), the first that applies in
 *  the browser winning. */
function importTarget(value: unknown): string | undefined {
	if (typeof value === 'string') return value;
	if (!value || typeof value !== 'object') return undefined;
	for (const [key, condition] of Object.entries(value)) {
		if (!CLIENT_CONDITIONS.has(key)) continue;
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
	const clientLocales = opts.clientLocales ?? false;
	let root = process.cwd();
	let localesAbs = '';
	let aliases: Alias[] = [];
	let manifest: I18nKeyManifest = { routes: {} };
	let server: ViteDevServer | undefined;
	let logger: Pick<Logger, 'warn'> = { warn: (msg) => console.warn(msg) };
	const manifestModuleIds = new Set<string>();
	let localesLeftOut = 0;

	// Compared as POSIX paths: Vite hands `handleHotUpdate` normalized (forward-slash) paths, while
	// `path.resolve` and the watcher give native ones on Windows.
	const isLocaleFile = (file: string) => {
		const f = toPosix(file);
		return f === localesAbs || f.startsWith(localesAbs + '/');
	};

	// Cached across dev updates: what was read of each file, its resolved imports, and its scan.
	// Cleared after production builds so sources aren't kept in memory.
	const sources = new Map<string, Source>();
	const edges = new Map<string, string[]>();
	const scans = new Map<string, ScanResult>();
	const resolved = new Map<string, string | undefined>();
	let entries = new Map<string, string[]>();
	let notFoundFiles: string[] = [];
	let reachable = new Set<string>();
	let names: Names = collectNames([]);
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
		cached = readSource(src, file.endsWith('.svelte'));
		sources.set(file, cached);
		return cached;
	}

	/** Drop what was read of a file: its source, its resolved imports and its scan. */
	function forget(file: string): void {
		sources.delete(file);
		edges.delete(file);
		scans.delete(file);
	}

	const callsCreateI18n = (id: string) => {
		try {
			return /\bcreateI18n\b/.test(readFileSync(id.split('?')[0], 'utf8'));
		} catch {
			return false; // a virtual module
		}
	};

	const isScanned = (file: string) =>
		!REMOTE_FILE_RE.test(file) && !isLocaleFile(file) && dirname(file) !== OWN_DIR;

	function importsOf(file: string): string[] {
		let out = edges.get(file);
		if (!out) {
			out = [];
			for (const spec of source(file).imports) {
				const target = resolveImport(file, spec);
				if (target && isScanned(target)) out.push(target);
			}
			edges.set(file, out);
		}
		return out;
	}

	function scan(file: string): ScanResult {
		let result = scans.get(file);
		if (!result) {
			result = scanKeys(
				source(file),
				names,
				(path) => path.startsWith('.') && isLocaleFile(resolve(dirname(file), path))
			);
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

	function reportDynamic(file: string, found: Dynamic[]): void {
		for (const { line, what, kind } of found) {
			const where = `${toPosix(relative(root, file))}:${line}`;
			if (reported.has(`${where} ${what}`)) continue;
			reported.add(`${where} ${what}`);
			const ship = 'so routes that render it ship full dictionaries.';
			logger.warn(
				`[svelte-i18n] ${where}: ` +
					(kind === 'import'
						? `the scanner can't tell which files ${what} loads, ${ship}`
						: kind === 'value'
							? `\`${what}\` is passed on instead of called, and the scanner can't see with ` +
								`which keys, ${ship} Call it here with literal keys and pass the texts, or ` +
								`rename the variable if it isn't the translation function.`
							: `${what} uses a key the scanner can't read, ${ship} Use literal keys, or a ` +
								`static prefix like t(\`errors.\${code}\`), which ships just that subtree.`)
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
		notFoundFiles = filesIn(routesAbs, LAYOUT_FILE_RE);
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
		for (const files of [...entries.values(), notFoundFiles]) files.forEach(visit);
		reachable = nextReachable;
		// A file no route reaches any more isn't followed for changes, so what was read of it
		// could go stale: forget it, and read it again if it comes back.
		for (const file of sources.keys()) {
			if (!reachable.has(file)) forget(file);
		}

		const nextNames = collectNames([...reachable].map(source));
		if ((['t', 'translator', 'instance'] as const).some((k) => !sameSet(names[k], nextNames[k]))) {
			names = nextNames;
			scans.clear();
		}

		const keysOf = (files: string[]): string[] => {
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
			return keys.has(ALL_KEYS) ? [ALL_KEYS] : [...keys].sort();
		};
		manifest = {
			routes: Object.fromEntries([...entries].map(([id, files]) => [id, keysOf(files)])),
			notFound: keysOf(notFoundFiles)
		};
	}

	function build(): void {
		sources.clear();
		edges.clear();
		scans.clear();
		resolved.clear();
		names = collectNames([]);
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

		config() {
			const define = { __SVELTE_I18N_CLIENT_LOCALES__: String(clientLocales) };
			if (!toPosix(OWN_DIR).includes('/node_modules/')) return { define };
			// Installed: keep the dev server from pre-bundling the library, on the server too, where some
			// adapters turn it on. `transform` doesn't see pre-bundled files, so every route would get
			// every key in development, hiding what production leaves out.
			const optimizeDeps = {
				exclude: [PACKAGE_NAME],
				include: [`${PACKAGE_NAME} > intl-messageformat`]
			};
			return { define, optimizeDeps, environments: { ssr: { optimizeDeps } } };
		},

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
			// Called per environment. In dev, configureServer() just scanned; the browser build has no
			// use for the manifest.
			if (!server && this?.environment?.name !== 'client') build();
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
				// Most edits touch markup/logic without changing imports, names, or t() keys.
				if (
					prevSource &&
					prevScan &&
					JSON.stringify([prevSource.imports, prevSource.bindings]) ===
						JSON.stringify([nextSource.imports, nextSource.bindings])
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
				scans.clear();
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

		// Leave the config's locale files out of the browser build: those imported by the file that calls
		// createI18n(). Another import of a file kept next to them is the app's business. The dev
		// server has no bundle to keep them out of; the library gives a notice there.
		resolveId: {
			order: 'pre',
			async handler(id, importer, options) {
				if (clientLocales || server || options.kind !== 'dynamic-import' || !importer) return undefined;
				if (this.environment.name !== 'client') return undefined;
				const target = await this.resolve(id, importer, { ...options, skipSelf: true });
				if (!target || !isLocaleFile(target.id.split('?')[0]) || !callsCreateI18n(importer)) return undefined;
				localesLeftOut++;
				return NO_LOCALE_ID;
			}
		},

		buildEnd(error) {
			if (error || clientLocales || server || this.environment?.name !== 'client') return;
			if (localesLeftOut === 0) {
				logger.warn(
					`[svelte-i18n] No locale file was left out of the browser build, so all their texts are ` +
						`public. The file that calls createI18n() should import them, as in ` +
						`\`load: () => import('./locales/fr')\`, from ${localesDir} or the \`localesDir\` you give ` +
						`svelteI18n(). If this is intended, pass \`clientLocales: true\`.`
				);
			}
			localesLeftOut = 0;
		},

		load(id) {
			return id === NO_LOCALE_ID ? `throw new Error(${JSON.stringify(NO_LOCALE_ERROR)});` : undefined;
		},

		transform(code, id) {
			if (!MANIFEST_FILE_RE.test(id)) return undefined;
			if (!code.includes(MANIFEST_SENTINEL)) return undefined;
			manifestModuleIds.add(id);
			// The browser has no use for the list of routes and keys, and shouldn't show it.
			const shown = this.environment?.name === 'client' ? { routes: {} } : manifest;
			return {
				code: `export const manifest = ${JSON.stringify(shown)};\n`,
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
