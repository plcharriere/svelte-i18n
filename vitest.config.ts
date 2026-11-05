import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [svelte()],
	resolve: {
		alias: {
			'$app/navigation': fileURLToPath(new URL('./tests/stubs/app-navigation.ts', import.meta.url))
		}
	},
	test: {
		include: ['tests/**/*.test.ts'],
		environment: 'node',
		// `.svelte.ts` files need Svelte's compiler so `$state` runes resolve.
		// Without this, the runes are read as undefined globals in Vitest.
		server: {
			deps: {
				inline: [/\.svelte\.(js|ts)$/]
			}
		}
	}
});
