import { sveltekit } from '@sveltejs/kit/vite';
import { svelteI18n } from '@plcharriere/svelte-i18n/vite';
import { defineConfig } from 'vite';

// One app, built in several ways (see ../setup.mjs):
// - `path`, `cookie`, `domain`: the three modes (and `dev`: `path`, in the dev server);
// - `assets`: path mode with everything that changes how pages are made: texts in static files, a
//   base path, prerendered pages and Svelte's async mode.
const app = (process.env.APP ?? 'dev').replace('dev', 'path');
const assets = app === 'assets';

export default defineConfig({
	plugins: [
		svelteI18n({ check: 'error', localeAssets: assets }),
		sveltekit({
			paths: assets ? { base: '/app', origin: 'http://localhost:5204' } : {},
			compilerOptions: { runes: true, experimental: { async: assets } }
		})
	],
	define: { __APP__: JSON.stringify(app) },
	preview: { allowedHosts: true }
});
