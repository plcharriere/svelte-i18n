// How the Vite plugin runs the app's locale files during a build: on their own, not through the
// app's Vite plugins, since SvelteKit's modules don't work outside the app.
import type { Plugin, ResolvedConfig } from 'vite';

export const PACKAGE_NAME = '@plcharriere/svelte-i18n';
const AUTHORING_ID = '\0svelte-i18n:authoring';
const EMPTY_ID = '\0svelte-i18n:empty';

export type RunOptions = {
	root: string;
	config?: ResolvedConfig;
	/** What stands in for this library, whose real code needs SvelteKit. */
	library: string;
	/** The app's own `#` imports and aliases: the file an import names, if it's one of the app's. */
	resolveImport: (from: string, spec: string) => string | undefined;
	/** Whether a file is this library's own source (a checkout that imports it, like its demo). */
	isLibrary: (file: string) => boolean;
	/** Imports that can't work here (SvelteKit's modules, components) give `undefined` instead of failing. */
	lenient?: boolean;
	plugin?: Omit<Plugin, 'name'>;
};

/** Run a module, a file or one that `plugin` provides. Returns its exports and the files that ran. */
export async function runFile(
	entry: string,
	{ root, config, library, resolveImport, isLibrary, lenient, plugin }: RunOptions
): Promise<{ module: Record<string, unknown>; files: string[] }> {
	const { runnerImport } = await import('vite');
	// Vite reads no .env file here: give the app's variables, or they'd be missing from the texts.
	// (The name is in two parts for svelte-package, which would take it for a use of these variables.)
	const env = Object.entries(config?.env ?? {}).map(([name, value]) => [
		`import.meta.${'env'}.${name}`,
		JSON.stringify(value)
	]);
	// Aliases, since Vite has Node import installed packages without asking the plugins.
	const alias = [{ find: new RegExp(`^${PACKAGE_NAME}$`), replacement: AUTHORING_ID }];
	if (lenient) {
		const missing = new RegExp(`^(?:\\$(?:app|env|service-worker)(?:/.*)?|${PACKAGE_NAME}/server|.*\\.svelte)$`);
		alias.push({ find: missing, replacement: EMPTY_ID });
	}
	const { module, dependencies } = await runnerImport<Record<string, unknown>>(entry, {
		root,
		mode: config?.mode,
		define: { ...config?.define, ...Object.fromEntries(env) },
		logLevel: 'error',
		resolve: { alias },
		plugins: [
			{
				name: 'svelte-i18n:app',
				enforce: 'pre',
				resolveId(id, importer) {
					if (id === AUTHORING_ID || id === EMPTY_ID) return id;
					if (!importer) return undefined;
					const target = resolveImport(importer.split('?')[0], id);
					return target && isLibrary(target) ? AUTHORING_ID : target;
				},
				load: (id) => (id === AUTHORING_ID ? library : id === EMPTY_ID ? 'export default undefined;' : undefined)
			},
			...(plugin ? [{ name: 'svelte-i18n:run', enforce: 'pre' as const, ...plugin }] : [])
		]
	});
	return { module, files: dependencies.filter((path) => path && !path.startsWith('\0')) };
}
