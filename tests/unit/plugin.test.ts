import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { svelteI18n } from '../../src/lib/plugin.ts';

let root: string;

function file(rel: string, contents: string) {
	const full = join(root, rel);
	mkdirSync(join(full, '..'), { recursive: true });
	writeFileSync(full, contents);
}

function setup(plugin: Plugin) {
	(plugin.configResolved as (cfg: { root: string }) => void)({ root });
	(plugin.buildStart as () => void)();
}

function transform(plugin: Plugin, id: string, code: string) {
	const fn = plugin.transform as unknown as (
		code: string,
		id: string
	) => { code: string; map: null } | undefined;
	return fn.call({}, code, id);
}

type Manifest = Record<'routes' | 'layouts', Record<string, string[]>> & { notFound: string[] };

function getManifest(plugin: Plugin): Manifest {
	const result = transform(
		plugin,
		'/anywhere/manifest.ts',
		'export const __slot = "@svelte-i18n-manifest-slot";\nexport const manifest = { routes: {} };'
	);
	if (!result) throw new Error('transform did not produce output');
	const m = result.code.match(/= (\{.*?\});/s);
	if (!m) throw new Error(`unexpected transform output: ${result.code}`);
	return JSON.parse(m[1]);
}

/** The manifest with, for each route, all the keys it gets: its own and those of its layouts. */
function getRoutes(plugin: Plugin): { routes: Record<string, string[]>; notFound: string[] } {
	const { routes, layouts = {}, notFound = [] } = getManifest(plugin);
	const all = (id: string, own: string[]) => {
		const above = Object.keys(layouts).filter((dir) => dir === '/' || `${id}/`.startsWith(`${dir}/`));
		const keys = [...above.flatMap((dir) => layouts[dir]), ...own];
		// A key is listed once, however many layouts and pages use it.
		if (!keys.includes('*')) expect(new Set(keys).size).toBe(keys.length);
		return keys.includes('*') ? ['*'] : keys.sort();
	};
	return {
		routes: Object.fromEntries(Object.entries(routes).map(([id, own]) => [id, all(id, own)])),
		notFound: all('/', notFound)
	};
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'svelte-i18n-plugin-'));
	// A SvelteKit 3 app declares `#lib` as a subpath import.
	file(
		'package.json',
		JSON.stringify({ imports: { '#lib': './src/lib/index.js', '#lib/*': './src/lib/*' } })
	);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe('svelteI18n plugin — manifest extraction', () => {
	it('scans t aliases, static template literals, side-effect and root-absolute imports', () => {
		file('src/lib/keys.ts', "export const k = () => t('side.effect');");
		file('src/lib/abs.ts', "export const k = () => t('root.absolute');");
		file('src/lib/A.svelte', "<script>t('a.comp');</script>");
		file(
			'src/routes/+page.svelte',
			[
				'<script>',
				"import { t as tr, setLocale } from '../i18n';",
				"import '#lib/keys';",
				"import A from '#lib/A.svelte';",
				"import { k } from '/src/lib/abs.ts';",
				"tr('aliased.key'); t(`static.template`); t(`dyn.${x}`);",
				'</script>'
			].join('\n')
		);
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/']).toEqual([
			'a.comp',
			'aliased.key',
			'dyn.*',
			'root.absolute',
			'side.effect',
			'static.template'
		]);
	});

	it('includes keys from +error.svelte boundaries at and above the route', () => {
		file('src/routes/+error.svelte', "<script>t('errors.root');</script>");
		file('src/routes/shop/+error.svelte', "<script>t('errors.shop');</script>");
		file('src/routes/shop/cart/+page.svelte', "<script>t('cart.title');</script>");
		file('src/routes/about/+page.svelte', "<script>t('about.title');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/shop/cart']).toEqual(['cart.title', 'errors.root', 'errors.shop']);
		expect(m.routes['/about']).toEqual(['about.title', 'errors.root']);
	});

	it('scans universal loads (translator), not server loads', () => {
		file(
			'src/routes/+layout.ts',
			"export const load = ({ data }) => { const tr = i18n.translator(data); return { a: tr('layout.load') }; };"
		);
		file(
			'src/routes/blog/+page.ts',
			"export const load = async ({ parent }) => { const t = translator(await parent()); return { title: t('blog.load') }; };"
		);
		file('src/routes/blog/+page.server.ts', "export const load = () => ({ x: t('blog.server') });");
		file('src/routes/blog/+page.svelte', "<script>t('blog.page');</script>");
		// A load file alone doesn't make a page.
		file('src/routes/api/+page.ts', "export const load = () => ({ x: t('api.load') });");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/blog']).toEqual(['blog.load', 'blog.page', 'layout.load']);
		expect(m.routes['/api']).toBeUndefined();
	});

	it("doesn't scan remote functions, which run on the server", () => {
		file(
			'src/routes/posts/+page.svelte',
			"<script>import { getPosts } from './posts.remote'; t('posts.title');</script>"
		);
		file(
			'src/routes/posts/posts.remote.ts',
			"import { query } from '$app/server'; import { t } from '#lib/i18n'; import './labels';\n" +
				"export const getPosts = query(async (key) => [t('server.only'), t(key)]);"
		);
		file('src/routes/posts/labels.ts', "export const label = () => t('server.label');");
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/posts']).toEqual(['posts.title']);
	});

	it('handles @ layout-reset page and layout file names', () => {
		file('src/routes/(app)/+layout@.svelte', "<script>t('app.layout');</script>");
		file('src/routes/(app)/settings/+page@(app).svelte', "<script>t('settings.title');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/(app)/settings']).toEqual(['app.layout', 'settings.title']);
	});

	it('resolves .js specifiers that name .ts sources', () => {
		file('src/lib/format.ts', "export const f = () => t('lib.format');");
		file('src/lib/state.svelte.ts', "export const s = () => t('lib.state');");
		file(
			'src/routes/+page.svelte',
			"<script>import { f } from '#lib/format.js'; import { s } from '#lib/state.svelte.js';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/']).toEqual(['lib.format', 'lib.state']);
	});

	it('follows export-from barrels and dynamic imports', () => {
		file('src/lib/components/Card.svelte', "<script>t('card.title');</script>");
		file('src/lib/components/Modal.svelte', "<script>t('modal.title');</script>");
		file('src/lib/components/Lazy.svelte', "<script>t('lazy.title');</script>");
		file(
			'src/lib/components/index.ts',
			"export { default as Card } from './Card.svelte';\nexport * from './more';"
		);
		file('src/lib/components/more.ts', "export { default as Modal } from './Modal.svelte';");
		file(
			'src/routes/+page.svelte',
			"<script>import { Card } from '#lib/components'; const L = import('#lib/components/Lazy.svelte');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/']).toEqual(['card.title', 'lazy.title', 'modal.title']);
	});

	it("picks up string aliases from Vite's resolved config (kit.alias)", () => {
		file('src/ui/Button.svelte', "<script>t('ui.button');</script>");
		file('src/routes/+page.svelte', "<script>import B from '$ui/Button.svelte';</script>");
		const plugin = svelteI18n();
		(plugin.configResolved as (cfg: unknown) => void)({
			root,
			resolve: {
				alias: [
					{ find: '$ui', replacement: join(root, 'src/ui') },
					{ find: /^\$x/, replacement: '/ignored' },
					{ find: '$app', replacement: join(root, 'node_modules/@sveltejs/kit/src/runtime/app') }
				]
			}
		});
		(plugin.buildStart as () => void)();
		expect(getRoutes(plugin).routes['/']).toEqual(['ui.button']);
	});

	it('extracts t() keys from a single page', () => {
		file('src/routes/+page.svelte', "<script>t('home.title'); t('home.body');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['home.body', 'home.title']);
	});

	it('builds per-route manifests', () => {
		file('src/routes/+page.svelte', "<script>t('home.title');</script>");
		file('src/routes/cart/+page.svelte', "<script>t('cart.title');</script>");
		file('src/routes/about/+page.svelte', "<script>t('about.title');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['home.title']);
		expect(m.routes['/cart']).toEqual(['cart.title']);
		expect(m.routes['/about']).toEqual(['about.title']);
	});

	it('propagates root layout keys to every route', () => {
		file('src/routes/+layout.svelte', "<script>t('nav.home'); t('nav.cart');</script>");
		file('src/routes/+page.svelte', "<script>t('home.title');</script>");
		file('src/routes/cart/+page.svelte', "<script>t('cart.title');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['home.title', 'nav.cart', 'nav.home']);
		expect(m.routes['/cart']).toEqual(['cart.title', 'nav.cart', 'nav.home']);
	});

	it('propagates intermediate layout keys', () => {
		file('src/routes/+layout.svelte', "<script>t('nav.home');</script>");
		file('src/routes/admin/+layout.svelte', "<script>t('admin.header');</script>");
		file('src/routes/admin/users/+page.svelte', "<script>t('admin.users.list');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/admin/users']).toEqual([
			'admin.header',
			'admin.users.list',
			'nav.home'
		]);
	});

	it('follows relative imports', () => {
		file(
			'src/routes/cart/+page.svelte',
			"<script>import Card from './Card.svelte';</script>"
		);
		file(
			'src/routes/cart/Card.svelte',
			"<script>t('cart.card.title'); t('cart.card.body');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/cart']).toEqual(['cart.card.body', 'cart.card.title']);
	});

	it('follows #lib subpath imports, including conditional ones', () => {
		file('src/lib/Widget.svelte', "<script>t('widget.label');</script>");
		file('src/shared/util.ts', "t('shared.util');");
		file(
			'package.json',
			JSON.stringify({
				imports: {
					'#lib/*': './src/lib/*',
					'#shared/*.js': { types: './src/shared/*.ts', default: './src/shared/*.ts' }
				}
			})
		);
		file(
			'src/routes/+page.svelte',
			"<script>import Widget from '#lib/Widget.svelte'; import { u } from '#shared/util.js';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['shared.util', 'widget.label']);
	});

	it('follows custom aliases', () => {
		file('src/components/Button.svelte', "<script>t('button.label');</script>");
		file(
			'src/routes/+page.svelte',
			"<script>import Button from '$components/Button.svelte';</script>"
		);
		const plugin = svelteI18n({ aliases: { $components: 'src/components' } });
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['button.label']);
	});

	it('handles transitive imports', () => {
		file('src/lib/inner.ts', "export const greet = t('inner.greet');");
		file('src/lib/outer.ts', "import { greet } from './inner';");
		file(
			'src/routes/+page.svelte',
			"<script>import { greet } from '#lib/outer';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toContain('inner.greet');
	});

	it('turns template literals with a static head into prefixes', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('static.key'); t(`dynamic.${name}`); t('concat.' + x, { n });</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['concat.*', 'dynamic.*', 'static.key']);
	});

	it('scans .t() member calls (i18n instances), not other methods or aliases as methods', () => {
		file(
			'src/routes/+page.svelte',
			"<script>import { t as tr } from '#lib/i18n'; i18n.t('member.key'); obj.tr('not.this'); set('not.this'); t('actual.key');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['actual.key', 'member.key']);
	});

	it('scans calls through a renamed destructuring', () => {
		file(
			'src/routes/+page.svelte',
			"<script>const { t: tr } = i18n; tr('renamed.key');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/']).toEqual(['renamed.key']);
	});

	describe('dynamic keys', () => {
		const warnings: string[] = [];
		const setupWithLogger = (plugin: Plugin) => {
			warnings.length = 0;
			(plugin.configResolved as (cfg: unknown) => void)({
				root,
				logger: { warn: (msg: string) => warnings.push(msg) }
			});
			(plugin.buildStart as () => void)();
		};

		it('ship full dictionaries to the routes that render them, with a warning', () => {
			file(
				'src/lib/Status.svelte',
				"<script>import { t } from '#lib/i18n';\nlet { code } = $props();</script>\n<p>{t(code)}</p>"
			);
			file('src/routes/+layout.svelte', "<script>t('nav.home');</script>");
			file(
				'src/routes/status/+page.svelte',
				"<script>import Status from '#lib/Status.svelte'; t('status.title');</script>"
			);
			file('src/routes/about/+page.svelte', "<script>t('about.title');</script>");
			const plugin = svelteI18n();
			setupWithLogger(plugin);
			const m = getRoutes(plugin);
			expect(m.routes['/status']).toEqual(['*']);
			expect(m.routes['/about']).toEqual(['about.title', 'nav.home']);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain('src/lib/Status.svelte:3');
			expect(warnings[0]).toContain('t(code)');
		});

		it('count calls through a translator() in a universal load', () => {
			file('src/routes/+page.svelte', "<script>t('page.key');</script>");
			file(
				'src/routes/+page.ts',
				"export const load = async ({ parent }) => { const tr = translator(await parent()); return { x: tr(key) }; };"
			);
			const plugin = svelteI18n();
			setupWithLogger(plugin);
			expect(getRoutes(plugin).routes['/']).toEqual(['*']);
			expect(warnings[0]).toContain('src/routes/+page.ts:1');
		});

		it('count member calls and ternaries, reported once per call across rebuilds', () => {
			file(
				'src/routes/+page.svelte',
				"<script>import { t } from 'x'; i18n.t(key); t(ok ? 'a' : other);</script>"
			);
			const plugin = svelteI18n();
			setupWithLogger(plugin);
			expect(getRoutes(plugin).routes['/']).toEqual(['*']);
			expect(warnings).toHaveLength(2);
			(plugin.buildStart as () => void)();
			expect(warnings).toHaveLength(2);
		});

		it("don't take an apostrophe-t in text for a call, and read through TypeScript assertions", () => {
			file(
				'src/routes/+page.svelte',
				[
					'<script lang="ts">',
					"import { t } from '#lib/i18n';",
					"const a = t('typed.key' as const);",
					"const b = t('checked.key' satisfies string, { n: 1 });",
					'</script>',
					"<p>Don't (ever) do that. It can’t (yet) work, and isn't(really) a call.</p>"
				].join('\n')
			);
			const plugin = svelteI18n();
			setupWithLogger(plugin);
			expect(getRoutes(plugin).routes['/']).toEqual(['checked.key', 'typed.key']);
			expect(warnings).toEqual([]);
		});

		it('ignore other functions named t, declarations, comments and non-key arguments', () => {
			file(
				'src/routes/+page.svelte',
				[
					'<script>',
					"import { t } from '#lib/i18n';",
					'// t(commented)',
					'/* t(block) */',
					'const ease = t(0.5); t(); t({ a: 1 });',
					"t('real.key');",
					'</script>',
					'<!-- {t(html)} -->'
				].join('\n')
			);
			file('src/lib/util.ts', 'function t(x) { return x; } export const y = (t) => t(value);');
			file('src/routes/util/+page.svelte', "<script>import '#lib/util';</script>");
			const plugin = svelteI18n();
			setupWithLogger(plugin);
			const m = getRoutes(plugin);
			expect(m.routes['/']).toEqual(['real.key']);
			expect(m.routes['/util']).toEqual([]);
			expect(warnings).toEqual([]);
		});
	});

	it('deduplicates keys', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('hello'); t('hello'); t('hello');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['hello']);
	});

	it('extracts both single and double-quoted calls', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('single.key'); t(\"double.key\");</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['double.key', 'single.key']);
	});

	it('returns sorted keys', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('zebra'); t('apple'); t('mango');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['apple', 'mango', 'zebra']);
	});

	it('handles cyclic imports without infinite loop', () => {
		file('src/lib/a.ts', "import './b'; export const x = t('a.key');");
		file('src/lib/b.ts', "import './a'; export const y = t('b.key');");
		file(
			'src/routes/+page.svelte',
			"<script>import { x } from '#lib/a';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['a.key', 'b.key']);
	});

	it('only scans <script> blocks for imports in .svelte files', () => {
		file(
			'src/routes/+page.svelte',
			'<script>t(\'real.key\');</script>\n<p>import "fake/path"</p>'
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['real.key']);
	});

	it('produces an empty manifest when routes dir does not exist', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes).toEqual({});
	});

	it('honors a custom routesDir option', () => {
		file('app/pages/+page.svelte', "<script>t('custom.key');</script>");
		const plugin = svelteI18n({ routesDir: 'app/pages' });
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['custom.key']);
	});

	it('survives non-existent imports (resolveImport returns undefined)', () => {
		file(
			'src/routes/+page.svelte',
			"<script>import x from './missing'; t('home');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toEqual(['home']);
	});

	it('caches parsed files across the same build (shared layout read once)', () => {
		// A shared layout-keys file referenced from multiple routes should only be
		// scanned once per build. The behavior we can observe: keys collected
		// correctly across all routes that import it.
		file('src/lib/strings.ts', "export const x = t('shared.key');");
		file(
			'src/routes/a/+page.svelte',
			"<script>import { x } from '#lib/strings';</script>"
		);
		file(
			'src/routes/b/+page.svelte',
			"<script>import { x } from '#lib/strings';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/a']).toEqual(['shared.key']);
		expect(m.routes['/b']).toEqual(['shared.key']);
	});

	it('resolves an alias-only import (no trailing path)', () => {
		file('src/lib/index.ts', "export const x = t('lib.entry');");
		file(
			'src/routes/+page.svelte',
			"<script>import { x } from '#lib';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getRoutes(plugin);
		expect(m.routes['/']).toContain('lib.entry');
	});
});

describe('svelteI18n plugin — transform hook', () => {
	it('replaces manifest.ts content when sentinel is present', () => {
		file('src/routes/+page.svelte', "<script>t('home');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const result = transform(
			plugin,
			'/path/to/manifest.ts',
			'export const __slot = "@svelte-i18n-manifest-slot";\nexport const manifest = { routes: {} };'
		);
		expect(result).not.toBeUndefined();
		expect(result!.code).toContain('"home"');
		expect(result!.code).toMatch(/^export const manifest = /);
	});

	it('skips files without the sentinel', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const result = transform(
			plugin,
			'/path/to/manifest.ts',
			'export const manifest = { routes: {} };'
		);
		expect(result).toBeUndefined();
	});

	it('skips files not named manifest.{ts,js,mjs,mts}', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const result = transform(
			plugin,
			'/path/to/other.ts',
			'export const __slot = "@svelte-i18n-manifest-slot";'
		);
		expect(result).toBeUndefined();
	});

	it('matches manifest.js, .mjs, .mts as well as .ts', () => {
		const plugin = svelteI18n();
		setup(plugin);
		for (const ext of ['ts', 'js', 'mjs', 'mts']) {
			const result = transform(
				plugin,
				`/path/to/manifest.${ext}`,
				'export const __slot = "@svelte-i18n-manifest-slot";'
			);
			expect(result, ext).not.toBeUndefined();
		}
	});

	it('matches manifest paths with query strings', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const result = transform(
			plugin,
			'/path/to/manifest.ts?v=123',
			'export const __slot = "@svelte-i18n-manifest-slot";'
		);
		expect(result).not.toBeUndefined();
	});
});

describe('svelteI18n plugin — hotUpdate', () => {
	// Calls the hook as Vite does, for one environment; returns its result and the events it sent.
	const hotUpdate = (plugin: Plugin, environment: 'client' | 'ssr', file: string) => {
		const sent: unknown[] = [];
		const hook = plugin.hotUpdate as (this: unknown, options: { file: string }) => unknown;
		const result = hook.call(
			{ environment: { name: environment, hot: { send: (m: unknown) => sent.push(m) } } },
			{ file }
		);
		return { result, sent };
	};
	const changed = { type: 'custom', event: 'svelte-i18n:locale-changed' };

	it('tells the browser to refetch its data instead of reloading, for .ts and .json locales', () => {
		const plugin = svelteI18n();
		setup(plugin);
		for (const name of ['en.ts', 'en.json', 'shared/helper.ts']) {
			expect(hotUpdate(plugin, 'client', join(root, 'src/locales', name))).toEqual({
				result: [],
				sent: [changed]
			});
		}
	});

	it("leaves the server's update alone, so it reloads the file", () => {
		const plugin = svelteI18n();
		setup(plugin);
		expect(hotUpdate(plugin, 'ssr', join(root, 'src/locales/en.ts'))).toEqual({
			result: undefined,
			sent: []
		});
	});

	it('leaves other files alone, including a sibling directory sharing the prefix', () => {
		const plugin = svelteI18n();
		setup(plugin);
		for (const file of ['src/routes/+page.svelte', 'src/locales-admin/en.ts']) {
			expect(hotUpdate(plugin, 'client', join(root, file)).result).toBeUndefined();
		}
	});
});

describe('svelteI18n plugin — calls and imports it used to miss', () => {
	const scan = (extra: Record<string, unknown> = {}) => {
		const warnings: string[] = [];
		const plugin = svelteI18n();
		(plugin.configResolved as (cfg: unknown) => void)({
			root,
			logger: { warn: (msg: string) => warnings.push(msg) },
			...extra
		});
		(plugin.buildStart as () => void)();
		return { routes: getRoutes(plugin).routes, warnings };
	};

	it('follows aliases given in another file: a renamed t, a default import, a renamed translator', () => {
		file(
			'src/i18n.ts',
			"import { createI18n } from 'x';\nexport const { t: translate, translator: tl } = createI18n({ locales: {} });"
		);
		file(
			'src/routes/+page.svelte',
			"<script>import { translate } from '../i18n';</script>\n<h1>{translate('home.title')}</h1>"
		);
		file(
			'src/routes/b/+page.svelte',
			"<script>import i18n, { t as tr } from '#lib/i18n';</script>\n<h1>{tr('b.title')}</h1>"
		);
		file(
			'src/routes/c/+page.ts',
			"import { tl } from '../../i18n';\nexport const load = async ({ parent }) => { const tr = tl(await parent()); return { title: tr('c.title') }; };"
		);
		file('src/routes/c/+page.svelte', '<p>c</p>');
		const { routes } = scan();
		expect(routes['/']).toEqual(['home.title']);
		expect(routes['/b']).toEqual(['b.title']);
		expect(routes['/c']).toEqual(['c.title']);
	});

	it('ships everything for arguments it cannot read, whatever they start with', () => {
		for (const arg of ["(ok ? 'a.x' : y)", "x ?? 'b.y'", "[...parts].join('.')", '!ok']) {
			file('src/routes/+page.svelte', `<script>import { t } from '#lib/i18n';</script><p>{t(${arg})}</p>`);
			expect(scan().routes['/'], arg).toEqual(['*']);
		}
	});

	it('reads both sides of a ternary, nested, prefixed or in parentheses', () => {
		const cases: Record<string, string[]> = {
			"ok ? 'a.x' : 'a.y'": ['a.x', 'a.y'],
			"(!ok ? 'b.x' : 'b.y'), { n: 1 }": ['b.x', 'b.y'],
			"a?.b ?? c ? 'x' : d ? 'y' : `z.${k}`": ['x', 'y', 'z.*'],
			"ok ? (x ? 'p' : 'q') : 'r' as Key": ['p', 'q', 'r'],
			"s === '?' ? 'k1' : 'k2:x'": ['k1', 'k2:x']
		};
		for (const [arg, keys] of Object.entries(cases)) {
			file('src/routes/+page.svelte', `<script>import { t } from '#lib/i18n';</script><p>{t(${arg})}</p>`);
			const { routes, warnings } = scan();
			expect(routes['/'], arg).toEqual(keys);
			expect(warnings).toEqual([]);
		}
	});

	describe('a t it cannot follow', () => {
		const i18n = "export const { t, translator } = createI18n({});\nexport const i18n = createI18n({});";
		const page = (script: string, markup = '') =>
			file('src/routes/+page.svelte', `<script lang="ts">import { t } from '../i18n';\n${script}</script>\n${markup}`);

		it('ships everything, with a warning at the line, when t is passed on instead of called', () => {
			const cases: [script: string, markup: string][] = [
				["import { menu } from './menu';", '{#each menu(t) as m}{m}{/each}'],
				['', "{['a.b'].map(t)}"],
				["label(t, 'a.b');", ''],
				['', '<Child {t} />'],
				['', '<Child translate={t} />'],
				["setContext('i18n', { t });", ''],
				["const api = { t, other: 1 };", ''],
				['', '{ok ? t : other}']
			];
			for (const [script, markup] of cases) {
				file('src/i18n.ts', i18n);
				page(script, markup);
				const { routes, warnings } = scan();
				expect(routes['/'], script + markup).toEqual(['*']);
				expect(warnings, script + markup).toHaveLength(1);
				expect(warnings[0]).toContain('passed on instead of called');
				expect(warnings[0]).toContain(`+page.svelte:${markup ? 3 : 2}:`);
			}
		});

		it('ships everything for an import() whose module is not named, except a locale loader', () => {
			file('src/i18n.ts', 'export const { t } = createI18n({ load: (c) => import(`./locales/${c}.ts`) });');
			page('', "{t('a')}{#await import(`./panels/${name}.svelte`) then P}<P.default />{/await}");
			const { routes, warnings } = scan();
			expect(routes['/']).toEqual(['*']);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain('import(`./panels/${name}.svelte`)');
			page('', "{t('a')}");
			expect(scan()).toEqual({ routes: { '/': ['a'] }, warnings: [] });
		});

		it('ships everything for a translator() used on the spot', () => {
			for (const use of ["translator(await parent())('home.title')", '({ t: translator(data) })']) {
				file('src/i18n.ts', i18n);
				page('');
				file('src/routes/+page.ts', `import { translator } from '../i18n';\nexport const load = async ({ parent, data }) => { return ${use}; };`);
				expect(scan().routes['/'], use).toEqual(['*']);
			}
		});

		it('never loses a call to a misread file: names like <StyledCard>, slashes that divide', () => {
			file('src/i18n.ts', i18n);
			for (const [script, markup] of [
				['', '<StyledCard>{t(key)}</StyledCard>'],
				['', "<StyleGuide />\n<p>{t(key)}</p><p>{t(ok ? 'a' : 'b')}</p>"],
				['', '<style-switcher>{t(key)}</style-switcher>'],
				['', "<ScriptTag src='x' /> <p>Don't worry</p><p>{t(key)}</p>"],
				['', '<p>{w! / h} {t(key)}</p>'],
				['', '<li>{i++ / total} {t(key)}</li>'],
				['const ratio = w! / h; const label = t(key); // w/h', ''],
				['const half = of / 2; const l = t(key); // 1/2', '']
			]) {
				page(script, markup);
				expect(scan().routes['/'], script + markup).toEqual(['*']);
			}
			page('', "{#if !/^a/.test(x)}{t('a')}{/if}<style>p { color: red }</style>{t('b')}");
			expect(scan()).toEqual({ routes: { '/': ['a', 'b'] }, warnings: [] });
		});

		it('ships everything when t is passed on through an object, a binding or a wrapper', () => {
			file('src/lib/menu.ts', 'export const menu = (t) => ITEMS.map((i) => t(i.key));');
			for (const script of [
				'menu(i18n.t);',
				'const { t } = i18n; menu(t);',
				'const t = i18n.t; menu(t);',
				"const { t } = getContext('i18n'); menu(t);",
				'const { t } = i18n; items.map(t.bind(null));',
				"import { t } from '@acme/i18n'; menu(t);",
				"import tr from '../lib/default'; tr('home.title');",
				"import { tr } from '../lib/wrap'; tr('home.title');"
			]) {
				file('src/i18n.ts', i18n);
				file('src/lib/default.ts', "export { t as default } from '../i18n';");
				file('src/lib/wrap.ts', "import { t } from '../i18n';\nexport function tr(...args) { return t(...args); }");
				file('src/routes/+page.svelte', `<script>import { i18n } from '../i18n'; import { menu } from '../lib/menu'; ${script}</script>`);
				const { routes, warnings } = scan();
				expect(routes['/'], script).toEqual(['*']);
				expect(warnings, script).toHaveLength(1);
			}
		});

		it('knows a parameter named t, as Svelte transitions have, from the translator', () => {
			file('src/i18n.ts', i18n);
			page(
				[
					'const fade = () => ({ css: (t: number) => `opacity: ${t}; top: ${1 - t}px`, tick: (t) => { move(t); } });',
					'function ease(t: number) { return t * t; }',
					'const linear = t => t'
				].join('\n'),
				"{t('a')}"
			);
			expect(scan()).toEqual({ routes: { '/': ['a'] }, warnings: [] });
			page('const linear = (t) => t\nmenu(t)', "{t('a')}"); // the last one is the translator
			expect(scan().routes['/']).toEqual(['*']);
		});

		it('leaves other values named t alone', () => {
			file('src/i18n.ts', i18n);
			page(
				[
					"const ids = todos.map((t) => t.id).concat(tags.map(t => t['x']));",
					'const o = { t: 1 }; type T = typeof t;',
					'function ease(t: number) { return 1 - t; }',
					"// t is great, keys.map(t)",
					"const s = 'press t to translate';"
				].join('\n').replace('return 1 - t;', "return 1;"),
				"{#each tags as t (t.id)}{t.name}{/each}<p title=\"t\">Press t (or T) // {i18nT}</p>{t('a')}"
			);
			expect(scan()).toEqual({ routes: { '/': ['a'] }, warnings: [] });
			// `t` as a time, in a file that has nothing to do with translations.
			file('src/routes/anim.ts', 'export const draw = ({ t }) => { const progress = t; paint(progress, t); };');
			page("import './anim';", "{t('a')}");
			expect(scan()).toEqual({ routes: { '/': ['a'] }, warnings: [] });
		});
	});

	it('reads each {…} of the markup on its own, whatever stands next to it', () => {
		file('src/i18n.ts', 'export const { t } = createI18n({});');
		const list = '<List render={row => row.name} />';
		const cases: Record<string, string[]> = {
			// `('a') … :else … row =>` isn't an arrow function's parameters and return type.
			[`{#if x}{t('a')}{:else}${list}{/if}`]: ['a'],
			[`{x ? t('a') : name}${list}`]: ['a'],
			[`{#await p}{t('a')}{:then rows}${list}{/await}`]: ['a'],
			[`{#if x}{menu(t)}{:else}${list}{/if}`]: ['*'],
			[`{x ? menu(t) : name}${list}`]: ['*'],
			// Nor does a function's body go on after its `}`.
			['<A css={(t) => 1 - t} /><B label={t} />']: ['*'],
			["<A css={(t) => 1 - t} />{t('a')}"]: ['a'],
			['<A pick={x ? menu(t) : row => row.name} />']: ['*'],
			["<A css={async(t) => move(t)} />{t('a')}"]: ['a']
		};
		for (const [markup, keys] of Object.entries(cases)) {
			file('src/routes/+page.svelte', `<script>import { t } from '../i18n';</script>\n${markup}`);
			expect(scan().routes['/'], markup).toEqual(keys);
		}
	});

	it('tells the t of an i18n instance from the t of something else', () => {
		file('src/i18n.ts', "export const i18n = createI18n({});\nexport const { t } = i18n;\nexport default i18n;");
		const cases: Record<string, string[]> = {
			// A drag and drop's `session.t`.
			'const s = session; const tr = s.t, item = place(tr);': ['a'],
			"import { i18n } from '../i18n'; const tr = i18n.t; menu(tr);": ['*'],
			"import app from '../i18n'; const tr = app.t; menu(tr);": ['*'],
			"import * as app from '../i18n'; const tr = app.t; menu(tr);": ['*'],
			// Called, it can only be a translation.
			"const s = session; const tr = s.t; tr('b');": ['a', 'b'],
			'const s = session; const tr = s.t; tr(key);': ['*']
		};
		for (const [script, keys] of Object.entries(cases)) {
			file('src/routes/+page.svelte', `<script>${script}</script>{t('a')}`);
			expect(scan().routes['/'], script).toEqual(keys);
		}
	});

	it('follows t under other names in the same file, and chained across files', () => {
		const cases: Record<string, string> = {
			"import { t } from '../i18n'; const tr = t;": "{tr('a.b')}",
			"import { i18n } from '../i18n'; const t = i18n.t;": "{t('a.b')}",
			"import { translate as tr } from '../lib/names';": "{tr('a.b')}",
			"import { say } from '../lib/names';": "{say('a.b')}",
			"import { t } from '../i18n';": "{t?.('a.b')}{t<'a.b'>('a.b')}"
		};
		file('src/i18n.ts', 'export const { t } = createI18n({});\nexport const i18n = createI18n({});');
		file('src/lib/names.ts', "import { t, i18n } from '../i18n';\nexport { t as translate };\nexport const say = i18n.t;");
		for (const [script, markup] of Object.entries(cases)) {
			file('src/routes/+page.svelte', `<script lang="ts">${script}</script>${markup}`);
			expect(scan(), script).toEqual({ routes: { '/': ['a.b'] }, warnings: [] });
		}
	});

	it('reads a translator() with a type annotation, and import() with a comment', () => {
		file('src/routes/+page.svelte', "<script>const P = import(/* @vite-ignore */ '../lib/Lazy.svelte');</script>");
		file('src/lib/Lazy.svelte', "{t('lazy.title')}");
		file('src/routes/+page.ts', "import { translator } from '../i18n';\nexport const load = async ({ parent }) => { const tr: Translate = translator(await parent()); return { x: tr('cart.title') }; };");
		file('src/i18n.ts', 'export const { t, translator } = createI18n({});');
		expect(scan()).toEqual({ routes: { '/': ['cart.title', 'lazy.title'] }, warnings: [] });
	});

	it('tells code from text: // in markup, regular expressions, closing blocks, nested templates', () => {
		const cases: Record<string, string[]> = {
			'<p>Ratio // {t(key)}</p>': ['*'],
			'<p>/* {t(key)} */</p>': ['*'],
			"{#if /['\"]/.test(x)}{t(key)}{/if}": ['*'],
			"{#if a}{x / 2}{/if}<b>1/2</b>{t('a')}{/* t(key) */ ''}": ['a'],
			"{`${a ? `it's ${t(key)}` : ''}`}": ['*'],
			"<!-- {t(key)} -->{t('a')}{'// '}{t('b')}": ['a', 'b'],
			"<style>a::before { content: '{t}' }</style>{t('a')}": ['a']
		};
		file('src/i18n.ts', 'export const { t } = createI18n({});');
		for (const [markup, keys] of Object.entries(cases)) {
			file('src/routes/+page.svelte', `<script>import { t } from '../i18n';</script>\n${markup}`);
			expect(scan().routes['/'], markup).toEqual(keys);
		}
	});

	it('resolves subpath imports with the conditions of a browser build', () => {
		file('package.json', JSON.stringify({ imports: { '#x': { node: './src/x.server.ts', browser: './src/x.client.ts', default: './src/x.ts' } } }));
		file('src/x.server.ts', "t('server')");
		file('src/x.client.ts', "t('client')");
		file('src/routes/+page.svelte', "<script>import '#x';</script>");
		expect(scan().routes['/']).toEqual(['client']);
	});

	it('reads the prefix of a template whose interpolation spans lines', () => {
		file(
			'src/routes/+page.svelte',
			"<script>import { t } from '#lib/i18n';</script>\n<p>{t(`errors.${\n  s === 404 ? 'notFound' : 'generic'\n}`)}</p>"
		);
		expect(scan().routes['/']).toEqual(['errors.*']);
	});

	it("doesn't take `//` inside a string for a comment", () => {
		file(
			'src/routes/+page.svelte',
			"<script>import { t } from '#lib/i18n'; const sep = ' // '; const label = t(k);</script>"
		);
		expect(scan().routes['/']).toEqual(['*']);
	});

	it('follows pattern aliases, as SvelteKit makes them for `$c/*`', () => {
		file('src/components/Card.svelte', "<script>t('card.title');</script>");
		file('src/routes/+page.svelte', "<script>import Card from '$c/Card.svelte';</script>");
		const alias = [{ find: /^\$c\/(.+)$/, replacement: `${join(root, 'src/components')}/$1` }];
		expect(scan({ resolve: { alias } }).routes['/']).toEqual(['card.title']);
	});

	it('follows import() in markup, and ships everything for import.meta.glob', () => {
		file('src/lib/Heavy.svelte', "<p>{t('heavy.title')}</p>");
		file('src/lib/widgets/Chart.svelte', "<p>{t('widgets.chart')}</p>");
		file(
			'src/routes/+page.svelte',
			"{#await import('#lib/Heavy.svelte') then { default: Heavy }}<Heavy />{/await}"
		);
		file(
			'src/routes/w/+page.svelte',
			"<script>const mods = import.meta.glob('#lib/widgets/*.svelte', { eager: true });</script>"
		);
		const { routes, warnings } = scan();
		expect(routes['/']).toEqual(['heavy.title']);
		expect(routes['/w']).toEqual(['*']);
		expect(warnings[0]).toContain("can't tell which files import.meta.glob(…) loads");
	});

	it('scans layout resets naming a group with a dot', () => {
		file('src/routes/(app.v2)/x/+layout@(app.v2).svelte', "<script>t('x.layout');</script>");
		file('src/routes/(app.v2)/x/y/+page.svelte', "<script>t('y.page');</script>");
		expect(scan().routes['/(app.v2)/x/y']).toEqual(['x.layout', 'y.page']);
	});

	it('stays fast on a large app: 200 routes sharing 200 components (was ~2 s)', () => {
		const barrel: string[] = [];
		for (let i = 0; i < 200; i++) {
			file(
				`src/lib/c/C${i}.svelte`,
				`<script>import { u } from '#lib/u/u${i % 20}'; import { v } from '../v';</script>{t('c.k${i}')}`
			);
			barrel.push(`export { default as C${i} } from './c/C${i}.svelte';`);
		}
		for (let i = 0; i < 20; i++) file(`src/lib/u/u${i}.ts`, "import { v } from '../v'; export const u = 1;");
		file('src/lib/v.ts', 'export const v = 1;');
		file('src/lib/index.ts', barrel.join('\n'));
		file('src/routes/+layout.svelte', "<script>import * as L from '#lib';</script>");
		for (let i = 0; i < 200; i++) file(`src/routes/r${i}/+page.svelte`, `{t('p.k${i}')}`);
		const start = performance.now();
		const { routes } = scan();
		expect(performance.now() - start).toBeLessThan(1000);
		expect(routes['/r7']).toHaveLength(201);
	});

	it('does not crawl or scan locale files referenced by load: () => import(...)', () => {
		file('src/locales/en.ts', `export default { docs: "Example: t('admin.secret') or i18n.t(dyn)" };`);
		file(
			'src/i18n.ts',
			`export const { t } = createI18n({ locales: { en: { load: () => import('./locales/en') } } });`
		);
		file(
			'src/routes/+page.svelte',
			`<script>import { t } from '../i18n';</script><p>{t('home.title')}</p>`
		);
		const { routes, warnings } = scan();
		expect(routes['/']).toEqual(['home.title']);
		expect(warnings).toEqual([]);
	});

	it('follows aliases re-exported through a barrel (`export { t as tr }`)', () => {
		file('src/lib/i18n.ts', `export const t = (k: string) => k;`);
		file('src/lib/barrel.ts', `export { t as tr } from './i18n';`);
		file(
			'src/routes/+page.svelte',
			`<script>import { tr } from '#lib/barrel';</script><p>{tr('cart.title')}</p>`
		);
		expect(scan().routes['/']).toEqual(['cart.title']);
	});

	it('skips the `types` condition in package.json subpath imports', () => {
		file(
			'package.json',
			JSON.stringify({
				imports: {
					'#utils': { types: './src/utils.d.ts', default: './src/utils.ts' }
				}
			})
		);
		file('src/utils.d.ts', 'export declare function label(): string;');
		file('src/utils.ts', `import { t } from './i18n'; export const label = () => t('util.label');`);
		file('src/i18n.ts', 'export const t = (k: string) => k;');
		file(
			'src/routes/+page.svelte',
			`<script>import { label } from '#utils';</script><p>{label()}</p>`
		);
		expect(scan().routes['/']).toEqual(['util.label']);
	});
});

describe('svelteI18n plugin — the page for unmatched URLs', () => {
	it('lists the keys of the root layout and error page, not of deeper ones', () => {
		file('src/routes/+layout.svelte', "<script>import './nav';</script>");
		file('src/routes/nav.ts', "t('nav.home');");
		file('src/routes/+error.svelte', "{t('errors.' + status)}");
		file('src/routes/admin/+layout.svelte', "{t('admin.nav')}");
		file('src/routes/admin/+page.svelte', "{t('admin.title')}");
		const plugin = svelteI18n();
		setup(plugin);
		expect((getRoutes(plugin) as { notFound?: string[] }).notFound).toEqual(['errors.*', 'nav.home']);
	});
});

describe('svelteI18n plugin — locale files in the browser build', () => {
	type Resolve = (id: string, importer: string, o: { kind: string }) => Promise<string | undefined>;
	const resolveWith = (plugin: Plugin, environment: string) => {
		const { handler } = plugin.resolveId as unknown as { handler: Resolve };
		const context = {
			environment: { name: environment },
			resolve: async (id: string) => ({ id: join(root, 'src', id) + '?x' })
		};
		return (id: string, kind: string, importer = 'src/i18n.ts') =>
			handler.call(context, id, join(root, importer), { kind });
	};

	it("replaces the config's load() imports by an explanation, and nothing else", async () => {
		file('src/i18n.ts', "export const { t } = createI18n({ locales: { fr: { load: () => import('./locales/fr') } } });");
		file('src/routes/+page.svelte', "<script>const c = import('../locales/countries.fr');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const client = resolveWith(plugin, 'client');
		const stub = await client('./locales/fr.ts', 'dynamic-import');
		expect(await (plugin.load as (id: string) => unknown)(stub!)).toMatch(/^throw new Error\(.*clientLocales: true/);
		expect(await client('./Lazy.svelte', 'dynamic-import')).toBeUndefined();
		expect(await client('./locales/fr.ts', 'import-statement')).toBeUndefined();
		expect(await resolveWith(plugin, 'ssr')('./locales/fr.ts', 'dynamic-import')).toBeUndefined();
		// A page loading its own data from the same folder.
		expect(await client('./locales/countries.fr.ts', 'dynamic-import', 'src/routes/+page.svelte')).toBeUndefined();
	});

	it('says so when no locale file was left out, unless asked to keep them', async () => {
		file('src/i18n.ts', 'createI18n({});');
		for (const [options, use, expected] of [
			[{}, false, 1],
			[{}, true, 0],
			[{ clientLocales: true }, false, 0]
		] as const) {
			const warnings: string[] = [];
			const plugin = svelteI18n(options);
			(plugin.configResolved as (cfg: unknown) => void)({ root, logger: { warn: (m: string) => warnings.push(m) } });
			if (use) await resolveWith(plugin, 'client')('./locales/fr.ts', 'dynamic-import');
			const buildEnd = plugin.buildEnd as (this: unknown, error?: Error) => void;
			buildEnd.call({ environment: { name: 'ssr' } });
			buildEnd.call({ environment: { name: 'client' } });
			expect(warnings.filter((w) => w.includes('texts are public'))).toHaveLength(expected);
		}
	});

	it('keeps the list of routes and keys out of the browser too', () => {
		file('src/routes/admin/+page.svelte', "{t('admin.secret')}");
		const plugin = svelteI18n();
		setup(plugin);
		const emit = plugin.transform as unknown as (code: string, id: string) => { code: string };
		const code = (name: string) =>
			emit.call({ environment: { name } }, "'@svelte-i18n-manifest-slot'", '/x/manifest.js').code;
		expect(code('ssr')).toContain('admin.secret');
		expect(code('client')).not.toContain('admin');
	});

	it('keeps them with clientLocales, and tells the library either way', async () => {
		file('src/i18n.ts', 'createI18n({});');
		const keep = svelteI18n({ clientLocales: true });
		setup(keep);
		expect(await resolveWith(keep, 'client')('./locales/fr.ts', 'dynamic-import')).toBeUndefined();
		const flag = (plugin: Plugin) => (plugin.config as () => unknown)();
		expect(flag(keep)).toEqual({ define: { __SVELTE_I18N_CLIENT_LOCALES__: 'true' } });
		expect(flag(svelteI18n())).toEqual({ define: { __SVELTE_I18N_CLIENT_LOCALES__: 'false' } });
	});
});

describe('svelteI18n plugin — localeAssets', () => {
	const CONFIG = "export const { t } = createI18n({ locales: { fr: { load: () => import('./locales/fr') } } });";

	function setupAssets(config: Record<string, unknown> = {}) {
		file('src/i18n.ts', CONFIG);
		const warnings: string[] = [];
		const plugin = svelteI18n({ localeAssets: true });
		(plugin.configResolved as (cfg: unknown) => void)({
			root,
			cacheDir: join(root, 'cache'),
			logger: { warn: (m: string) => warnings.push(m) },
			...config
		});
		const watched: string[] = [];
		const resolveId = (path: string, environment = 'ssr', kind = 'dynamic-import', importer = 'src/i18n.ts') =>
			(plugin.resolveId as unknown as { handler: Function }).handler.call(
				{
					environment: { name: environment },
					resolve: async () => ({ id: join(root, path) })
				},
				path,
				join(root, importer),
				{ kind }
			) as Promise<string | undefined>;
		/** The module that replaces a locale file, and the JSON it reads. */
		const build = async (path: string) => {
			const id = await resolveId(path);
			const code = (await (plugin.load as Function).call(
				{ addWatchFile: (f: string) => watched.push(f) },
				id
			)) as string;
			const asset = JSON.parse(code.match(/import url from (".*");/)![1]).replace('?url&no-inline', '') as string;
			return { id: id!, code, asset, texts: JSON.parse(readFileSync(asset, 'utf8')) };
		};
		return { plugin, resolveId, build, watched, warnings };
	}

	it('replaces a locale file of the server build by a function reading its texts', async () => {
		file(
			'src/locales/fr.ts',
			"import { schema, typed } from '@plcharriere/svelte-i18n';\n" +
				"export default schema({ nav: { home: 'Accueil' }, n: typed<{ n: number }>('{n} été') });"
		);
		const { build } = setupAssets();
		const { code, asset, texts, id } = await build('src/locales/fr.ts');
		expect(texts).toEqual({ nav: { home: 'Accueil' }, n: '{n} été' });
		expect(asset).toMatch(/\/fr\.json$/);
		expect(code).toContain("import { read } from '$app/server';");
		expect(code).toContain('export default () => read(url).json();');
		expect(code).not.toContain('Accueil');
		// Vite goes by the extension to tell what a module is.
		expect(id).toMatch(/\.js$/);
	});

	it('takes JSON files, named exports and folders, each with its own asset', async () => {
		file('src/locales/pt.json', '{"hi":"Olá"}');
		file('src/locales/es/index.ts', "export default { hi: 'Hola' };");
		file('src/locales/es.ts', "export const hi = 'Hola!';");
		const { build } = setupAssets();
		const [pt, folder, single] = [
			await build('src/locales/pt.json'),
			await build('src/locales/es/index.ts'),
			await build('src/locales/es.ts')
		];
		expect(pt.id).toMatch(/\.js$/);
		expect([pt.texts, folder.texts, single.texts]).toEqual([{ hi: 'Olá' }, { hi: 'Hola' }, { hi: 'Hola!' }]);
		expect(folder.asset).toMatch(/\/es\.json$/);
		expect(single.asset).toMatch(/\/es\.json$/);
		expect(folder.asset).not.toBe(single.asset);
	});

	it("gives locale files the app's imports, constants and variables", async () => {
		file('src/lib/brand.ts', "import more from './more.json'; export const brand: string = 'Acme' + more.suffix;");
		file('src/lib/more.json', '{"suffix":" SA"}');
		file('src/shared.ts', "export const legal = 'Mentions';");
		file(
			'src/locales/fr.ts',
			"import { brand } from '#lib/brand.js';\nimport { legal } from '../shared';\n" +
				'declare const __YEAR__: string;\n' +
				'export default { a: brand, b: legal, c: __YEAR__, d: import.meta.env.VITE_CITY, e: String(import.meta.env.PROD) };'
		);
		const { build, watched } = setupAssets({
			mode: 'production',
			define: { __YEAR__: '"2031"' },
			env: { VITE_CITY: 'Paris "20e"', PROD: true }
		});
		const { texts } = await build('src/locales/fr.ts');
		expect(texts).toEqual({ a: 'Acme SA', b: 'Mentions', c: '2031', d: 'Paris "20e"', e: 'true' });
		expect(watched.map((f) => f.slice(f.lastIndexOf('/src/')))).toEqual(
			expect.arrayContaining(['/src/locales/fr.ts', '/src/lib/brand.ts', '/src/lib/more.json', '/src/shared.ts'])
		);
	});

	it("names the file it can't run", async () => {
		file('src/locales/fr.ts', "import { base } from '$app/paths'; export default { hi: base };");
		const { build } = setupAssets();
		await expect(build('src/locales/fr.ts')).rejects.toThrow(
			/`localeAssets` couldn't run src\/locales\/fr\.ts .*\$app\/paths/s
		);
	});

	it('leaves the rest alone: the browser build, other imports, the dev server', async () => {
		file('src/locales/fr.ts', 'export default {};');
		file('src/routes/+page.svelte', "<script>import('../locales/fr');</script>");
		const { plugin, resolveId } = setupAssets();
		const NO_LOCALE = await resolveId('src/locales/fr.ts', 'client');
		expect(await (plugin.load as Function)(NO_LOCALE)).toMatch(/^throw new Error/);
		expect(await resolveId('src/locales/fr.ts', 'ssr', 'import-statement')).toBeUndefined();
		expect(await resolveId('src/locales/fr.ts', 'ssr', 'dynamic-import', 'src/routes/+page.svelte')).toBeUndefined();
		expect(await resolveId('src/Lazy.svelte')).toBeUndefined();
		(plugin.configureServer as Function)({ watcher: { on() {} }, ws: { send() {} } });
		expect(await resolveId('src/locales/fr.ts')).toBeUndefined();
	});

	it('says so when it found no locale file', async () => {
		file('src/locales/fr.ts', 'export default {};');
		for (const found of [true, false]) {
			const { plugin, resolveId, warnings } = setupAssets();
			if (found) await resolveId('src/locales/fr.ts');
			(plugin.buildEnd as Function).call({ environment: { name: 'ssr' } });
			expect(warnings.filter((w) => w.includes('`localeAssets` found no locale file'))).toHaveLength(found ? 0 : 1);
		}
	});
});

describe('svelteI18n plugin — the check of the translations', () => {
	const PACKAGE = '@plcharriere/svelte-i18n';
	const locales = "en: { load: () => import('./locales/en') }, fr: { load: async () => import('./locales/fr') }";

	/** Build the server as Vite does, as far as this plugin sees it. Returns what it logs. */
	async function build(options: Parameters<typeof svelteI18n>[0] = {}, importers = ['src/i18n.ts']) {
		const warnings: string[] = [];
		const plugin = svelteI18n(options);
		(plugin.configResolved as (cfg: unknown) => void)({ root, logger: { warn: (m: string) => warnings.push(m) } });
		(plugin.buildStart as Function).call({ environment: { name: 'ssr' } });
		for (const importer of importers) {
			await (plugin.resolveId as unknown as { handler: Function }).handler.call(
				{ environment: { name: 'ssr' }, resolve: async () => null },
				'./locales/fr',
				join(root, importer),
				{ kind: 'dynamic-import' }
			);
		}
		await (plugin.buildEnd as Function).call({ environment: { name: 'ssr' } });
		return warnings;
	}

	beforeEach(() => {
		file('src/i18n.ts', `import { createI18n } from '${PACKAGE}';\nexport const { t, T } = createI18n({ locales: { ${locales} } });`);
		file(
			'src/locales/en.ts',
			`import { schema, typed } from '${PACKAGE}';\nexport default schema({ n: typed<{ n: number }>('{n}'), rich: '<terms>x</terms>' });`
		);
		file('src/locales/fr.ts', "export default { n: '{m}', rich: '<termes>x</termes>' };");
		file('src/routes/+page.svelte', "<script>import { T } from '../i18n';</script><T key=\"rich\" />");
	});

	it('reports by default, once, and fails the build only when asked', async () => {
		const problems = [
			"  fr: n uses {m}, which en doesn't, and not {n}",
			"  fr: rich uses <termes>, which en doesn't, and not <terms>"
		].join('\n');
		expect(await build()).toEqual([
			`[svelte-i18n] Translations to check in src/i18n.ts:\n${problems}\n` +
				'  Turn this check off with `svelteI18n({ check: false })`.'
		]);
		await expect(build({ check: 'error' })).rejects.toThrow(problems);
		expect(await build({ check: false })).toEqual([]);
	});

	it('is silent when all is well, or when only details differ and errors were asked for', async () => {
		file('src/locales/fr.ts', "export default { n: 'un', rich: '<terms>y</terms>' };");
		expect(await build({ check: 'error' })).toEqual([expect.stringContaining('fr: n leaves out {n}')]);
		file('src/locales/fr.ts', "export default { n: '{n} !', rich: '<terms>y</terms>' };");
		expect(await build({ check: 'error' })).toEqual([]);
		// Not a file that calls createI18n().
		file('src/other.ts', "import('./locales/fr');");
		file('src/locales/fr.ts', 'export default {};');
		expect(await build({}, ['src/other.ts'])).toEqual([]);
	});

	it("runs a config that imports SvelteKit's modules, components and the rest of this library", async () => {
		file('src/routes/Flag.svelte', '<p>flag</p>');
		file('src/lib/codes.ts', "export const DEFAULT = 'en';");
		file(
			'src/i18n.ts',
			[
				`import { createI18n, setLocale } from '${PACKAGE}';`,
				`import { createI18nHandle } from '${PACKAGE}/server';`,
				"import { dev } from '$app/environment';",
				"import { PUBLIC_ORIGIN } from '$env/static/public';",
				"import Flag from './routes/Flag.svelte';",
				"import { DEFAULT } from '#lib/codes';",
				`export const i18n = createI18n({ defaultLocale: DEFAULT, strict: dev, seo: { origin: PUBLIC_ORIGIN }, locales: { ${locales} } });`,
				"export const title = i18n.t('n');",
				'export { Flag, setLocale, createI18nHandle };'
			].join('\n')
		);
		expect(await build()).toEqual([expect.stringContaining('fr: n uses {m}')]);
	});

	it("says so when it can't run the config", async () => {
		file('src/i18n.ts', "import { createI18n } from 'nowhere'; createI18n({}); import('./locales/fr');");
		const [message, ...others] = await build();
		expect(message).toMatch(/^\[svelte-i18n\] The translations weren't checked: src\/i18n\.ts can't run on its own\.\n  .*nowhere/);
		expect(others).toEqual([]);
		await expect(build({ check: 'error' })).rejects.toThrow("weren't checked");
	});
});

describe('svelteI18n plugin — comments inside import lists', () => {
	it('follows an import whose braces hold a comment with an apostrophe or a semicolon', () => {
		file(
			'src/routes/+page.svelte',
			[
				'<script>',
				'import {',
				"\tCard, // don't remove; used below",
				'\tButton /* it\'s here */',
				"} from './ui';",
				'</script>'
			].join('\n')
		);
		file('src/routes/ui.ts', "export const Card = () => t('card.title');");
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/']).toEqual(['card.title']);
	});

	it('still sees a dynamic key when the import of `t` sits under a comment', () => {
		file(
			'src/routes/+page.svelte',
			[
				'<script>',
				'import {',
				'\t// the translator',
				'\tt',
				"} from '../i18n';",
				'let { key } = $props();',
				'</script>',
				'<p>{t(key)}</p>'
			].join('\n')
		);
		const plugin = svelteI18n();
		setup(plugin);
		expect(getRoutes(plugin).routes['/']).toEqual(['*']);
	});
});

describe('svelteI18n plugin — dev manifest updates', () => {
	it('re-reads a file that was edited while no route imported it', async () => {
		file('src/routes/+page.svelte', "<script>import './u';</script>{t('page.key')}");
		file('src/routes/u.ts', "export const a = () => t('u.old');");
		const plugin = svelteI18n();
		(plugin.configResolved as (cfg: { root: string }) => void)({ root });
		const handlers: Record<string, (f: string) => Promise<void>> = {};
		(plugin.configureServer as (s: unknown) => void)({
			watcher: { on: (ev: string, fn: (f: string) => Promise<void>) => (handlers[ev] = fn) },
			ws: { send: () => {} },
			environments: { ssr: { moduleGraph: { getModuleById: () => undefined }, reloadModule: async () => {} } }
		});
		const page = join(root, 'src/routes/+page.svelte');
		expect(getRoutes(plugin).routes['/']).toEqual(['page.key', 'u.old']);

		file('src/routes/+page.svelte', "<script></script>{t('page.key')}");
		await handlers.change(page);
		expect(getRoutes(plugin).routes['/']).toEqual(['page.key']);

		file('src/routes/u.ts', "export const a = () => t('u.new');");
		await handlers.change(join(root, 'src/routes/u.ts'));

		file('src/routes/+page.svelte', "<script>import './u';</script>{t('page.key')}");
		await handlers.change(page);
		expect(getRoutes(plugin).routes['/']).toEqual(['page.key', 'u.new']);
	});

	it('reloads the manifest on the server and tells the browser when a route starts using a key', async () => {
		file('src/routes/+page.svelte', "<script>t('a');</script>");
		const plugin = svelteI18n();
		(plugin.configResolved as (cfg: { root: string }) => void)({ root });
		const handlers: Record<string, (f: string) => Promise<void>> = {};
		const sent: unknown[] = [];
		const reloaded: string[] = [];
		const manifestId = '/x/manifest.ts';
		(plugin.configureServer as (s: unknown) => void)({
			watcher: { on: (ev: string, fn: (f: string) => Promise<void>) => (handlers[ev] = fn) },
			ws: { send: (m: unknown) => sent.push(m) },
			environments: {
				ssr: {
					moduleGraph: { getModuleById: (id: string) => (id === manifestId ? { id } : undefined) },
					reloadModule: async (mod: { id: string }) => void reloaded.push(mod.id)
				}
			}
		});
		transform(plugin, manifestId, 'export const __slot = "@svelte-i18n-manifest-slot";');

		await handlers.change(join(root, 'src/routes/+page.svelte'));
		expect(reloaded).toEqual([]); // keys unchanged

		file('src/routes/+page.svelte', "<script>t('a'); t('b');</script>");
		await handlers.change(join(root, 'src/routes/+page.svelte'));
		expect(reloaded).toEqual([manifestId]);
		expect(sent).toEqual([{ type: 'custom', event: 'svelte-i18n:manifest-changed' }]);
		expect(getRoutes(plugin).routes['/']).toEqual(['a', 'b']);

		// Adding a new route or a new alias updates the manifest incrementally; locale edits are ignored.
		file('src/routes/new/+page.svelte', "<script>t('new.title');</script>");
		await handlers.add(join(root, 'src/routes/new/+page.svelte'));
		expect(getRoutes(plugin).routes['/new']).toEqual(['new.title']);

		file('src/locales/en.ts', "export default { a: 'edited' };");
		const reloadsBeforeLocaleEdit = reloaded.length;
		await handlers.change(join(root, 'src/locales/en.ts'));
		expect(reloaded.length).toBe(reloadsBeforeLocaleEdit);
	});
});

describe('svelteI18n plugin — t() calls that run only once', () => {
	function run(files: Record<string, string>, { options = {}, dev = false } = {}) {
		const warnings: string[] = [];
		const plugin = svelteI18n(options);
		const logger = { warn: (msg: string) => warnings.push(msg) };
		(plugin.configResolved as (cfg: unknown) => void)({ root, logger });
		file('src/i18n.ts', 'export const { t } = createI18n({});');
		for (const [name, code] of Object.entries(files)) file(name, code);
		if (dev) {
			const watcher = { on: () => {} };
			(plugin.configureServer as (server: unknown) => void)({ watcher });
		} else (plugin.buildStart as () => void)();
		const read = (name: string) => transform(plugin, join(root, name), 'compiled');
		for (const name of Object.keys(files)) read(name);
		return { warnings, read, end: () => (plugin.buildEnd as () => Promise<void>).call({} as never) };
	}
	const files = {
		'src/routes/+page.svelte': "<script>\nimport { t } from '../i18n';\nconst label = t('a');\n</script>{label}",
		'src/routes/+page.server.ts': "import { t } from '../i18n';\nconst A = t('a');\nconst B = t('b');\nexport const load = () => ({ c: t('c') });",
		'src/fine.ts': "import { t } from './i18n';\nexport const label = () => t('a');",
		'node_modules/x/index.ts': "import { t } from 'y';\nexport const label = t('a');"
	};

	it('are listed at the end of the build, server files included', async () => {
		const { warnings, read, end } = run(files);
		expect(warnings).toEqual([]);
		await end();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('src/routes/+page.server.ts:2, 3 (when the file loads, so every visitor');
		expect(warnings[0]).toContain('src/routes/+page.svelte:3 (when the component is created');
		expect(warnings[0]).not.toMatch(/fine|node_modules/);
		// The browser's build reads the same files after the server's.
		read('src/routes/+page.svelte');
		await end();
		expect(warnings).toHaveLength(1);
	});

	it('are said at once in development, and again only when they change', () => {
		const { warnings, read } = run(files, { dev: true });
		expect(warnings).toHaveLength(2);
		read('src/routes/+page.svelte');
		expect(warnings).toHaveLength(2);
		file('src/routes/+page.svelte', files['src/routes/+page.svelte'].replace('const', '\nconst'));
		read('src/routes/+page.svelte');
		expect(warnings[2]).toContain('src/routes/+page.svelte:4');
	});

	it('are cut short when there are many, and not looked for with `check: false`', async () => {
		const many = Object.fromEntries(
			Array.from({ length: 23 }, (_, i) => [`src/m${i}.ts`, "import { t } from './i18n';\nexport const a = t('a');"])
		);
		const { warnings, end } = run(many);
		await end();
		expect(warnings[0]).toContain('and 3 more files');
		const off = run(files, { options: { check: false } });
		await off.end();
		expect(off.warnings).toEqual([]);
	});
});
