import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
	const fn = plugin.transform as (
		code: string,
		id: string
	) => { code: string; map: null } | undefined;
	return fn(code, id);
}

function getManifest(plugin: Plugin): { routes: Record<string, string[]> } {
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
		expect(getManifest(plugin).routes['/']).toEqual([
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
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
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
		expect(getManifest(plugin).routes['/posts']).toEqual(['posts.title']);
	});

	it('handles @ layout-reset page and layout file names', () => {
		file('src/routes/(app)/+layout@.svelte', "<script>t('app.layout');</script>");
		file('src/routes/(app)/settings/+page@(app).svelte', "<script>t('settings.title');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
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
		expect(getManifest(plugin).routes['/']).toEqual(['lib.format', 'lib.state']);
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
		expect(getManifest(plugin).routes['/']).toEqual(['card.title', 'lazy.title', 'modal.title']);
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
		expect(getManifest(plugin).routes['/']).toEqual(['ui.button']);
	});

	it('extracts t() keys from a single page', () => {
		file('src/routes/+page.svelte', "<script>t('home.title'); t('home.body');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['home.body', 'home.title']);
	});

	it('builds per-route manifests', () => {
		file('src/routes/+page.svelte', "<script>t('home.title');</script>");
		file('src/routes/cart/+page.svelte', "<script>t('cart.title');</script>");
		file('src/routes/about/+page.svelte', "<script>t('about.title');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['home.title', 'nav.cart', 'nav.home']);
		expect(m.routes['/cart']).toEqual(['cart.title', 'nav.cart', 'nav.home']);
	});

	it('propagates intermediate layout keys', () => {
		file('src/routes/+layout.svelte', "<script>t('nav.home');</script>");
		file('src/routes/admin/+layout.svelte', "<script>t('admin.header');</script>");
		file('src/routes/admin/users/+page.svelte', "<script>t('admin.users.list');</script>");
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
		expect(m.routes['/']).toContain('inner.greet');
	});

	it('turns template literals with a static head into prefixes', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('static.key'); t(`dynamic.${name}`); t('concat.' + x, { n });</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['concat.*', 'dynamic.*', 'static.key']);
	});

	it('scans .t() member calls (i18n instances), not other methods or aliases as methods', () => {
		file(
			'src/routes/+page.svelte',
			"<script>import { t as tr } from '#lib/i18n'; i18n.t('member.key'); obj.tr('not.this'); set('not.this'); t('actual.key');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['actual.key', 'member.key']);
	});

	it('scans calls through a renamed destructuring', () => {
		file(
			'src/routes/+page.svelte',
			"<script>const { t: tr } = i18n; tr('renamed.key');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		expect(getManifest(plugin).routes['/']).toEqual(['renamed.key']);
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
			const m = getManifest(plugin);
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
			expect(getManifest(plugin).routes['/']).toEqual(['*']);
			expect(warnings[0]).toContain('src/routes/+page.ts:1');
		});

		it('count member calls and ternaries, reported once per call across rebuilds', () => {
			file(
				'src/routes/+page.svelte',
				"<script>import { t } from 'x'; i18n.t(key); t(ok ? 'a' : 'b');</script>"
			);
			const plugin = svelteI18n();
			setupWithLogger(plugin);
			expect(getManifest(plugin).routes['/']).toEqual(['*']);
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
			expect(getManifest(plugin).routes['/']).toEqual(['checked.key', 'typed.key']);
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
			const m = getManifest(plugin);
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
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['hello']);
	});

	it('extracts both single and double-quoted calls', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('single.key'); t(\"double.key\");</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['double.key', 'single.key']);
	});

	it('returns sorted keys', () => {
		file(
			'src/routes/+page.svelte',
			"<script>t('zebra'); t('apple'); t('mango');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['a.key', 'b.key']);
	});

	it('only scans <script> blocks for imports in .svelte files', () => {
		file(
			'src/routes/+page.svelte',
			'<script>t(\'real.key\');</script>\n<p>import "fake/path"</p>'
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['real.key']);
	});

	it('produces an empty manifest when routes dir does not exist', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes).toEqual({});
	});

	it('honors a custom routesDir option', () => {
		file('app/pages/+page.svelte', "<script>t('custom.key');</script>");
		const plugin = svelteI18n({ routesDir: 'app/pages' });
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['custom.key']);
	});

	it('survives non-existent imports (resolveImport returns undefined)', () => {
		file(
			'src/routes/+page.svelte',
			"<script>import x from './missing'; t('home');</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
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
		const m = getManifest(plugin);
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
		return { routes: getManifest(plugin).routes, warnings };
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
		for (const arg of ["(ok ? 'a.x' : 'a.y')", "!ok ? 'b.x' : 'b.y'", "[...parts].join('.')"]) {
			file('src/routes/+page.svelte', `<script>import { t } from '#lib/i18n';</script><p>{t(${arg})}</p>`);
			expect(scan().routes['/'], arg).toEqual(['*']);
		}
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
		expect(warnings[0]).toContain("doesn't follow import.meta.glob");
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
		expect(getManifest(plugin).routes['/']).toEqual(['card.title']);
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
		expect(getManifest(plugin).routes['/']).toEqual(['*']);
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
		expect(getManifest(plugin).routes['/']).toEqual(['page.key', 'u.old']);

		file('src/routes/+page.svelte', "<script></script>{t('page.key')}");
		await handlers.change(page);
		expect(getManifest(plugin).routes['/']).toEqual(['page.key']);

		file('src/routes/u.ts', "export const a = () => t('u.new');");
		await handlers.change(join(root, 'src/routes/u.ts'));

		file('src/routes/+page.svelte', "<script>import './u';</script>{t('page.key')}");
		await handlers.change(page);
		expect(getManifest(plugin).routes['/']).toEqual(['page.key', 'u.new']);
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
		expect(getManifest(plugin).routes['/']).toEqual(['a', 'b']);

		// Adding a new route or a new alias updates the manifest incrementally; locale edits are ignored.
		file('src/routes/new/+page.svelte', "<script>t('new.title');</script>");
		await handlers.add(join(root, 'src/routes/new/+page.svelte'));
		expect(getManifest(plugin).routes['/new']).toEqual(['new.title']);

		file('src/locales/en.ts', "export default { a: 'edited' };");
		const reloadsBeforeLocaleEdit = reloaded.length;
		await handlers.change(join(root, 'src/locales/en.ts'));
		expect(reloaded.length).toBe(reloadsBeforeLocaleEdit);
	});
});
