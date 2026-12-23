import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { svelteI18n } from '../../src/lib/plugin.ts';

// Differential test: after every random edit, the dev plugin's incremental manifest must equal
// what a fresh plugin builds from the same files.
function rng(seed: number) {
	return () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 0x100000000;
	};
}

function run(seed: number, steps: number) {
	const rand = rng(seed);
	const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
	const root = mkdtempSync(join(tmpdir(), 'i18n-prop-'));
	const write = (rel: string, src: string) => {
		mkdirSync(join(root, rel, '..'), { recursive: true });
		writeFileSync(join(root, rel), src);
	};
	write('package.json', JSON.stringify({ imports: { '#lib/*': './src/lib/*' } }));
	const libs = ['a', 'b', 'c', 'd', 'e'].map((n) => `src/lib/${n}.ts`);
	const comps = ['X', 'Y', 'Z'].map((n) => `src/lib/${n}.svelte`);
	const routes = ['', 'one', 'two', 'two/deep'].map((r) => `src/routes/${r ? r + '/' : ''}+page.svelte`);
	const layouts = ['src/routes/+layout.svelte', 'src/routes/two/+layout.svelte', 'src/routes/+error.svelte', 'src/routes/one/+page.ts'];
	const all = [...libs, ...comps, ...routes, ...layouts, 'src/lib/i18n.ts'];
	const tNames = ['t', 'tr', 'translate'];
	let tick = 0;
	const gen = (rel: string): string => {
		tick++;
		if (rel === 'src/lib/i18n.ts') {
			const alias = pick(tNames);
			return alias === 't' ? 'export const { t } = createI18n({});' : `export const { t: ${alias} } = createI18n({});`;
		}
		const imports: string[] = [];
		const targets = [...libs, ...comps].filter((x) => x !== rel);
		for (let i = 0; i < 3; i++) {
			if (rand() < 0.5) {
				const target = pick(targets);
				const spec = '#lib/' + target.slice('src/lib/'.length).replace(/\.ts$/, '');
				const style = rand();
				if (style < 0.3) imports.push(`import '${spec}';`);
				else if (style < 0.6) imports.push(`import {\n\tthing${i}, // don't drop\n\tother${i}\n} from '${spec}';`);
				else if (style < 0.8) imports.push(`export * from '${spec}';`);
				else imports.push(`const lazy${i} = () => import('${spec}');`);
			}
		}
		const name = pick(tNames);
		if (rand() < 0.7) imports.push(`import { ${name} } from '#lib/i18n';`);
		const calls: string[] = [];
		for (let i = 0; i < 3; i++) {
			const r = rand();
			if (r < 0.5) calls.push(`${name}('k${Math.floor(rand() * 12)}.v${tick % 3}')`);
			else if (r < 0.6) calls.push(`${name}(\`p${Math.floor(rand() * 4)}.\${x}\`)`);
			else if (r < 0.66) calls.push(`${name}(dyn)`);
			else if (r < 0.75) calls.push(`// ${name}('commented.k')`);
		}
		const body = imports.join('\n') + '\n' + calls.map((c) => (c.startsWith('//') ? c : `const v${calls.indexOf(c)} = ${c};`)).join('\n');
		return rel.endsWith('.svelte') ? `<script>\n${body}\n</script>\n<p>Don't (ever) stop</p>` : body;
	};
	for (const f of all) write(f, gen(f));

	const make = (dev: boolean) => {
		const plugin = svelteI18n() as unknown as Record<string, (...a: unknown[]) => unknown>;
		const handlers: Record<string, (f: string) => Promise<void>> = {};
		plugin.configResolved({ root, logger: { warn: () => {} }, resolve: { alias: [] } });
		if (dev) {
			plugin.configureServer({
				watcher: { on: (e: string, fn: (f: string) => Promise<void>) => (handlers[e] = fn) },
				ws: { send: () => {} },
				environments: { ssr: { moduleGraph: { getModuleById: () => undefined }, reloadModule: async () => {} } }
			});
		} else plugin.buildStart();
		const manifest = () => (plugin.transform("'@svelte-i18n-manifest-slot'", '/x/manifest.ts') as { code: string }).code;
		return { handlers, manifest };
	};
	const dev = make(true);
	return (async () => {
		const log: string[] = [];
		for (let step = 0; step < steps; step++) {
			const file = pick(all);
			const abs = join(root, file);
			const r = rand();
			if (!existsSync(abs)) {
				write(file, gen(file));
				log.push(`add ${file}`);
				await dev.handlers.add(abs);
			} else if (r < 0.12 && file !== 'src/lib/i18n.ts') {
				unlinkSync(abs);
				log.push(`unlink ${file}`);
				await dev.handlers.unlink(abs);
			} else {
				write(file, gen(file));
				log.push(`change ${file}`);
				await dev.handlers.change(abs);
			}
			const fresh = make(false).manifest();
			if (dev.manifest() !== fresh) {
				rmSync(root, { recursive: true, force: true });
				throw new Error(`seed ${seed} step ${step}: incremental != fresh after: ${log.slice(-6).join(' | ')}\ninc:   ${dev.manifest()}\nfresh: ${fresh}`);
			}
		}
		rmSync(root, { recursive: true, force: true });
	})();
}

it('incremental dev manifest equals a fresh build after random edits', async () => {
	for (let seed = 1; seed <= 8; seed++) await run(seed, 40);
	expect(true).toBe(true);
}, 60000);
