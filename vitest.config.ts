import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

const stub = (name: string) => fileURLToPath(new URL(`./tests/stubs/${name}`, import.meta.url));

export default defineConfig({
	resolve: {
		alias: {
			'$app/navigation': stub('app-navigation.ts'),
			'$app/paths': stub('app-paths.ts'),
			'$app/state': stub('app-state.svelte.ts')
		}
	},
	test: {
		// `.svelte.ts` files need Svelte's compiler so `$state` runes resolve.
		// Without this, the runes are read as undefined globals in Vitest.
		server: {
			deps: {
				inline: [/\.svelte\.(js|ts)$/]
			}
		},
		projects: [
			{
				extends: true,
				plugins: [svelte()],
				test: {
					name: 'node',
					include: ['tests/**/*.test.ts'],
					exclude: ['tests/**/*.dom.test.ts'],
					environment: 'node'
				}
			},
			{
				// Components mounted in a DOM: Svelte's client runtime, so effects run.
				extends: true,
				plugins: [svelte()],
				resolve: { conditions: ['browser'] },
				test: {
					name: 'dom',
					include: ['tests/**/*.dom.test.ts'],
					environment: 'happy-dom',
					environmentOptions: { happyDOM: { url: 'http://localhost/' } }
				}
			},
			{
				// The same, compiled with Svelte's async mode, which schedules effects differently.
				extends: true,
				plugins: [svelte({ compilerOptions: { experimental: { async: true } } })],
				resolve: { conditions: ['browser'] },
				test: {
					name: 'dom-async',
					include: ['tests/**/*.dom.test.ts'],
					environment: 'happy-dom',
					environmentOptions: { happyDOM: { url: 'http://localhost/' } }
				}
			}
		]
	}
});
