import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger, Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import type { AppTexts } from './check.ts';
import type { I18nKeyManifest } from './hooks.ts';
import { ALL_KEYS } from './prune.ts';
import { PACKAGE_NAME, runFile } from './run-file.ts';
import {
	collectNames,
	onceCalls,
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
	/**
	 * Keep the texts out of the server code: the build writes each locale your config loads as a JSON
	 * file next to the app's other static files, and the server reads it the first time the locale is
	 * needed. For translations too large for a platform's limit on server code. These files are
	 * public, for anyone who has their URL.
	 */
	localeAssets?: boolean;
	/**
	 * Compare the locales during the build, and report missing texts, messages that can't be read, and
	 * params or tags that the default locale doesn't have. `'error'` makes the build fail on them.
	 * Also points at the `t()` calls that run only once, whose text keeps its first language, in
	 * development too. `false` turns both off. Defaults to `true`.
	 */
	check?: boolean | 'error';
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

// What the config's locale files are in the browser build (see `clientLocales`).
const NO_LOCALE_ID = '\0svelte-i18n:no-locale';
const NO_LOCALE_ERROR =
	"[svelte-i18n] The browser build leaves the full locale files out, so they can't be loaded there. " +
	'Pass `svelteI18n({ clientLocales: true })` in vite.config to keep them.';

// The locale files of the server build with `localeAssets`: the file's path between these two. What
// replaces a file is JavaScript, and Vite goes by the end of the name: `fr.json` would be parsed.
const LOCALE_ASSET_PREFIX = '\0svelte-i18n:locale-asset:';
const LOCALE_ASSET_SUFFIX = '.js';
// What locale files import from this library when `localeAssets` runs them. In production these two
// return what they're given.
const AUTHORING_CODE = 'export const schema = (texts) => texts;\nexport const typed = (text) => text;\n';

// How many files with `t()` calls that run once a warning names.
const MAX_ONCE_FILES = 20;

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
	const localeAssets = opts.localeAssets ?? false;
	const check = opts.check ?? true;
	let root = process.cwd();
	let config: ResolvedConfig | undefined;
	let localesAbs = '';
	let aliases: Alias[] = [];
	let manifest: I18nKeyManifest = { routes: {} };
	let server: ViteDevServer | undefined;
	let logger: Pick<Logger, 'warn'> = { warn: (msg) => console.warn(msg) };
	const manifestModuleIds = new Set<string>();
	let localesLeftOut = 0;
	let localesAsAssets = 0;
	// The files that call createI18n() and import locales, found while the server is built.
	const configFiles = new Set<string>();
	// The `t()` calls that run once, by file: what to say of them, until it's said.
	const once = new Map<string, string>();
	const onceSaid = new Set<string>();
	// The keys `<T>` shows, in any route: there, `<` opens a tag.
	let taggedKeys = new Set<string>();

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
	// The files of each page, and of each layout with its error page, by the id of their folder.
	let pages = new Map<string, string[]>();
	let layouts = new Map<string, string[]>();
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
				(path) => path.startsWith('.') && isLocaleFile(resolve(dirname(file), path)),
				(module) => module !== PACKAGE_NAME && !module.startsWith('.') && !resolveImport(file, module)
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

	function findRoutes(): void {
		pages = new Map();
		layouts = new Map();
		const routesAbs = resolve(root, routesDir);
		const walk = (dir: string): void => {
			const names = readDir(dir);
			const files = (re: RegExp) => names.filter((name) => re.test(name)).map((name) => join(dir, name));
			const id = routeIdFromDir(dir, routesAbs);
			if (names.some((name) => PAGE_COMPONENT_RE.test(name))) pages.set(id, files(PAGE_FILE_RE));
			const layout = files(LAYOUT_FILE_RE);
			if (layout.length > 0) layouts.set(id, layout);
			for (const name of names) {
				const full = join(dir, name);
				if (isDirectory(full)) walk(full);
			}
		};
		walk(routesAbs);
	}

	function rebuildManifest(): void {
		if (pages.size === 0) {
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
		for (const files of [...pages.values(), ...layouts.values()]) files.forEach(visit);
		reachable = nextReachable;
		// A file no route reaches any more isn't followed for changes, so what was read of it
		// could go stale: forget it, and read it again if it comes back.
		for (const file of sources.keys()) {
			if (!reachable.has(file)) forget(file);
		}

		const nextNames = collectNames([...reachable].map(source));
		if ((['t', 'translator', 'T', 'instance'] as const).some((k) => !sameSet(names[k], nextNames[k]))) {
			names = nextNames;
			scans.clear();
		}

		taggedKeys = new Set();
		const keysOf = (files: string[]): Set<string> => {
			const keys = new Set<string>();
			const seen = new Set<string>();
			const collect = (file: string): void => {
				if (seen.has(file)) return;
				seen.add(file);
				const { keys: own, tagged, dynamic } = scan(file);
				for (const k of own) keys.add(k);
				for (const k of tagged) taggedKeys.add(k);
				if (dynamic.length > 0) {
					keys.add(ALL_KEYS);
					reportDynamic(file, dynamic);
				}
				for (const next of importsOf(file)) collect(next);
			};
			files.forEach(collect);
			return keys;
		};
		const layoutKeys = new Map([...layouts].map(([id, files]) => [id, keysOf(files)]));
		/** Those of `keys` that no layout above has, for a page or a layout of the folder `id`. */
		const ownKeys = (id: string, keys: Set<string>): string[] => {
			if (keys.has(ALL_KEYS)) return [ALL_KEYS];
			const above = [...layoutKeys].filter(
				([layout, own]) => own !== keys && (layout === '/' || `${id}/`.startsWith(`${layout}/`))
			);
			return [...keys].filter((key) => !above.some(([, own]) => own.has(key))).sort();
		};
		manifest = {
			routes: Object.fromEntries([...pages].map(([id, files]) => [id, ownKeys(id, keysOf(files))])),
			layouts: Object.fromEntries([...layoutKeys].map(([id, keys]) => [id, ownKeys(id, keys)])),
			notFound: []
		};
	}

	function build(): void {
		sources.clear();
		edges.clear();
		scans.clear();
		resolved.clear();
		names = collectNames([]);
		findRoutes();
		rebuildManifest();
		// In production builds (`buildStart` without a dev server), release the cached sources.
		if (!server) {
			sources.clear();
			edges.clear();
			scans.clear();
			resolved.clear();
		}
	}

	/** Look for `t()` calls that run once in a file of the app, in the server's code or the browser's. */
	function checkOnce(id: string): void {
		const path = toPosix(id);
		if (!/\.(?:svelte|[mc]?[jt]s)$/.test(path) || !path.startsWith(toPosix(root) + '/')) return;
		if (path.includes('/node_modules/') || path.includes('/.svelte-kit/')) return;
		if (dirname(id) === OWN_DIR || isLocaleFile(id)) return;
		let src: string;
		try {
			src = readFileSync(id, 'utf8'); // as written: other plugins have changed what they pass on
		} catch {
			return;
		}
		if (!/\bt\b/.test(src) && ![...names.t].some((name) => src.includes(name))) return;
		const calls = onceCalls(readSource(src, path.endsWith('.svelte')), names);
		const lines = (scope: string) => [...new Set(calls.filter((c) => c.scope === scope).map((c) => c.line))];
		const where = toPosix(relative(root, id));
		const said = [
			[lines('module'), 'when the file loads, so every visitor gets the same language'] as const,
			[lines('component'), 'when the component is created, so the text stays when the language changes'] as const
		]
			.filter(([found]) => found.length > 0)
			.map(([found, what]) => `${where}:${found.join(', ')} (${what})`);
		if (said.length > 0 && !onceSaid.has(said.join())) {
			onceSaid.add(said.join());
			once.set(id, said.join('\n  '));
			if (server) reportOnce();
		}
	}

	function reportOnce(): void {
		if (once.size === 0) return;
		const found = [...once.values()].sort();
		once.clear();
		const more = found.length > MAX_ONCE_FILES ? [`and ${found.length - MAX_ONCE_FILES} more files`] : [];
		logger.warn(
			`[svelte-i18n] These t() calls run only once:\n  ` +
				[...found.slice(0, MAX_ONCE_FILES), ...more].join('\n  ') +
				`\n  Call t() where the text is shown, or in a \`$derived\`, a function or a getter: ` +
				`\`get label() { return t('…') }\`.\n  If one is meant, write \`untrack(() => t('…'))\`.`
		);
	}

	/** How to run one of the app's files during the build. */
	const runOptions = () => ({
		root,
		config,
		resolveImport,
		isLibrary: (file: string) => dirname(file) === OWN_DIR
	});

	/** Compare the texts of the locales, and report what a visitor would notice. */
	async function checkTranslations(): Promise<void> {
		const { compareTexts, loadTexts } = await import('./check.ts');
		const report = (lines: string[], failing: boolean) => {
			const message = `[svelte-i18n] ${lines.join('\n  ')}`;
			if (failing && check === 'error') throw new Error(message);
			logger.warn(`${message}\n  Turn this check off with \`svelteI18n({ check: false })\`.`);
		};
		for (const file of configFiles) {
			const name = toPosix(relative(root, file));
			let apps: AppTexts[];
			try {
				apps = await loadTexts(file, runOptions());
			} catch (error) {
				report([`The translations weren't checked: ${name} can't run on its own.`, (error as Error).message], true);
				continue;
			}
			for (const app of apps) {
				const problems = compareTexts(app, taggedKeys);
				if (problems.length === 0) continue;
				report(
					[`Translations to check in ${name}:`, ...problems.map(({ text }) => text)],
					problems.some(({ minor }) => !minor)
				);
			}
		}
	}

	/** Write a locale file's texts as JSON, for Vite to make a static asset of. */
	function writeLocaleAsset(file: string, texts: unknown): string {
		const ext = extname(file);
		const name = basename(file, ext);
		// `locales/fr/index.ts` is `fr.json` too. A folder per file keeps the two apart.
		const locale = name === 'index' && toPosix(dirname(file)) !== localesAbs ? basename(dirname(file)) : name;
		const dir = join(config?.cacheDir ?? join(root, 'node_modules/.vite'), 'svelte-i18n', relative(localesAbs, file));
		mkdirSync(dir, { recursive: true });
		const out = join(dir, `${locale}.json`);
		writeFileSync(out, JSON.stringify(texts));
		return toPosix(out);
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

		configResolved(resolvedConfig) {
			config = resolvedConfig;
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
				findRoutes();
				rebuildManifest();
				await notifyIfChanged(before);
			};

			watcher.on('add', onAddOrUnlink);
			watcher.on('change', onChange);
			watcher.on('unlink', onAddOrUnlink);
		},

		// Leave the config's locale files out of the browser build, and with `localeAssets` out of the
		// server's: those imported by the file that calls createI18n(). Another import of a file kept
		// next to them is the app's business. The dev server has no bundle to keep them out of; the
		// library gives a notice there.
		resolveId: {
			order: 'pre',
			async handler(id, importer, options) {
				if (server || options.kind !== 'dynamic-import' || !importer) return undefined;
				const { name } = this.environment;
				if (name === 'ssr' && check && !configFiles.has(importer) && callsCreateI18n(importer)) {
					configFiles.add(importer);
				}
				const leaveOut = name === 'client' && !clientLocales;
				if (!leaveOut && !(name === 'ssr' && localeAssets)) return undefined;
				const target = await this.resolve(id, importer, { ...options, skipSelf: true });
				const file = target?.id.split('?')[0];
				if (!file || !isLocaleFile(file) || !callsCreateI18n(importer)) return undefined;
				if (leaveOut) {
					localesLeftOut++;
					return NO_LOCALE_ID;
				}
				localesAsAssets++;
				return LOCALE_ASSET_PREFIX + file + LOCALE_ASSET_SUFFIX;
			}
		},

		async buildEnd(error) {
			if (error || server) return;
			if (localeAssets && this.environment?.name === 'ssr') {
				if (localesAsAssets === 0) {
					logger.warn(
						`[svelte-i18n] \`localeAssets\` found no locale file, so the texts are still in the server ` +
							`code. The file that calls createI18n() should import them, as in ` +
							`\`load: () => import('./locales/fr')\`, from ${localesDir} or the \`localesDir\` you ` +
							`give svelteI18n().`
					);
				}
				localesAsAssets = 0;
			}
			reportOnce();
			if (this.environment?.name === 'ssr') await checkTranslations();
			if (clientLocales || this.environment?.name !== 'client') return;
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

		async load(id) {
			if (id === NO_LOCALE_ID) return `throw new Error(${JSON.stringify(NO_LOCALE_ERROR)});`;
			if (!id.startsWith(LOCALE_ASSET_PREFIX)) return undefined;
			const file = id.slice(LOCALE_ASSET_PREFIX.length, -LOCALE_ASSET_SUFFIX.length);
			let asset: string;
			try {
				const { module, files } = await runFile(file, { ...runOptions(), library: AUTHORING_CODE });
				for (const path of [file, ...files]) this.addWatchFile(path);
				asset = writeLocaleAsset(file, 'default' in module ? module.default : { ...module });
			} catch (error) {
				throw new Error(
					`[svelte-i18n] \`localeAssets\` couldn't run ${toPosix(relative(root, file))} during the build. ` +
						`Locale files can import your own files and npm packages, but not SvelteKit's modules ` +
						`(\`$app/…\`, \`$env/…\`) nor files another Vite plugin handles. ${(error as Error).message}`,
					{ cause: error }
				);
			}
			// `read()` is how SvelteKit gives the server its static files, whatever the adapter. The
			// library calls the function when it needs the texts (see `loadDictionary()`).
			return (
				`import { read } from '$app/server';\n` +
				`import url from ${JSON.stringify(`${asset}?url&no-inline`)};\n` +
				`export default () => read(url).json();\n`
			);
		},

		transform(code, id) {
			if (check) checkOnce(id);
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
