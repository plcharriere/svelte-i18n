// Prepares the browser tests: packs the library as npm would, installs it for copies of the test app,
// and builds one copy per variant, checking its types too. Run by `pnpm test:e2e`, before Playwright.
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const apps = join(here, '.apps');
const bin = (/** @type {string} */ name) => join(root, 'node_modules/.bin', name);
/** @type {import('node:child_process').ExecFileSyncOptions} */
const quiet = { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] };

execFileSync(bin('svelte-kit'), ['sync'], quiet);
execFileSync(bin('svelte-package'), [], quiet);

rmSync(apps, { recursive: true, force: true });
const installed = join(apps, 'node_modules/@plcharriere/svelte-i18n');
mkdirSync(installed, { recursive: true });
execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', apps], quiet);
const [tarball] = readdirSync(apps).filter((name) => name.endsWith('.tgz'));
execFileSync('tar', ['-xzf', join(apps, tarball), '-C', installed, '--strip-components=1']);

/** Run a command in a variant's copy, and give its output only if it fails. */
async function step(/** @type {string} */ variant, /** @type {string} */ name, /** @type {string[]} */ ...args) {
	try {
		const options = { cwd: join(apps, variant), env: { ...process.env, APP: variant } };
		await promisify(execFile)(bin(name), args, options);
	} catch (/** @type {any} */ error) {
		console.error(`${variant}: ${name} ${args.join(' ')} failed.\n${error.stderr || error.stdout}`);
		process.exitCode = 1;
	}
}

const variants = ['path', 'cookie', 'domain', 'assets'];
for (const variant of [...variants, 'dev']) cpSync(join(here, 'app'), join(apps, variant), { recursive: true });
await Promise.all([
	...variants.map((variant) => step(variant, 'vite', 'build')),
	// The types an app gets from the installed package.
	step('dev', 'svelte-kit', 'sync').then(() =>
		step('dev', 'svelte-check', '--tsconfig', './tsconfig.json', '--output', 'human')
	)
]);
