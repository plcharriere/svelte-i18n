import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { svelteI18n } from './src/lib/plugin.ts';

export default defineConfig({
	plugins: [
		// `LOCALE_ASSETS=1 pnpm build` puts the demo's texts in static files.
		svelteI18n({ localeAssets: !!process.env.LOCALE_ASSETS }),
		sveltekit({
			adapter: adapter(),
			// `BASE_PATH=/app pnpm dev` serves the demo under a base path.
			paths: { base: (process.env.BASE_PATH ?? '') as '' | `/${string}` },
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			}
		})
	]
});
