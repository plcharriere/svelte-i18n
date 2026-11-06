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
				"import '$lib/keys';",
				"import A from '$lib/A.svelte';",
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
			"<script>import { f } from '$lib/format.js'; import { s } from '$lib/state.svelte.js';</script>"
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
			"<script>import { Card } from '$lib/components'; const L = import('$lib/components/Lazy.svelte');</script>"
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

	it('follows $lib alias imports', () => {
		file('src/lib/Widget.svelte', "<script>t('widget.label');</script>");
		file(
			'src/routes/+page.svelte',
			"<script>import Widget from '$lib/Widget.svelte';</script>"
		);
		const plugin = svelteI18n();
		setup(plugin);
		const m = getManifest(plugin);
		expect(m.routes['/']).toEqual(['widget.label']);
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
			"<script>import { greet } from '$lib/outer';</script>"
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
			"<script>import { t as tr } from '$lib/i18n'; i18n.t('member.key'); obj.tr('not.this'); set('not.this'); t('actual.key');</script>"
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
				"<script>import { t } from '$lib/i18n';\nlet { code } = $props();</script>\n<p>{t(code)}</p>"
			);
			file('src/routes/+layout.svelte', "<script>t('nav.home');</script>");
			file(
				'src/routes/status/+page.svelte',
				"<script>import Status from '$lib/Status.svelte'; t('status.title');</script>"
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

		it('ignore other functions named t, declarations, comments and non-key arguments', () => {
			file(
				'src/routes/+page.svelte',
				[
					'<script>',
					"import { t } from '$lib/i18n';",
					'// t(commented)',
					'/* t(block) */',
					'const ease = t(0.5); t(); t({ a: 1 });',
					"t('real.key');",
					'</script>',
					'<!-- {t(html)} -->'
				].join('\n')
			);
			file('src/lib/util.ts', 'function t(x) { return x; } export const y = (t) => t(value);');
			file('src/routes/util/+page.svelte', "<script>import '$lib/util';</script>");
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
			"<script>import { x } from '$lib/a';</script>"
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
			"<script>import { x } from '$lib/strings';</script>"
		);
		file(
			'src/routes/b/+page.svelte',
			"<script>import { x } from '$lib/strings';</script>"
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
			"<script>import { x } from '$lib';</script>"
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

describe('svelteI18n plugin — handleHotUpdate', () => {
	it('returns [] for locale files (suppress default HMR)', () => {
		file('src/locales/en.ts', "export default { hello: 'Hello' };");
		const plugin = svelteI18n();
		setup(plugin);
		const fn = plugin.handleHotUpdate as (ctx: {
			file: string;
		}) => unknown;
		const result = fn({ file: join(root, 'src/locales/en.ts') });
		expect(result).toEqual([]);
	});

	it('returns undefined for non-locale files (default HMR)', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const fn = plugin.handleHotUpdate as (ctx: {
			file: string;
		}) => unknown;
		const result = fn({ file: join(root, 'src/routes/+page.svelte') });
		expect(result).toBeUndefined();
	});

	it('does not treat a sibling directory sharing the prefix as locale files', () => {
		const plugin = svelteI18n();
		setup(plugin);
		const fn = plugin.handleHotUpdate as (ctx: { file: string }) => unknown;
		expect(fn({ file: join(root, 'src/locales-admin/en.ts') })).toBeUndefined();
	});
});
