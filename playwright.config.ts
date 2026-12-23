import { defineConfig, devices } from '@playwright/test';

/** The test app's variants (see tests/e2e/setup.mjs), each served on its own port. */
const serve = (variant: string, port: number, command = 'preview') => ({
	command: `../../../../node_modules/.bin/vite ${command} --port ${port} --strictPort --host 127.0.0.1`,
	cwd: `tests/e2e/.apps/${variant}`,
	env: { APP: variant },
	port,
	reuseExistingServer: false
});

export default defineConfig({
	testDir: 'tests/e2e',
	testMatch: '*.e2e.ts',
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['github'], ['list']] : 'list',
	timeout: 15_000,
	expect: { timeout: 5_000 },
	use: { trace: 'retain-on-failure' },
	projects: [
		{
			name: 'chromium',
			use: {
				...devices['Desktop Chrome'],
				launchOptions: { args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] }
			}
		},
		{
			name: 'firefox',
			use: {
				...devices['Desktop Firefox'],
				launchOptions: { firefoxUserPrefs: { 'network.dns.localDomains': 'en.test,fr.test' } }
			},
			testIgnore: 'dev.e2e.ts'
		},
		// WebKit can't be told where `en.test` is.
		{ name: 'webkit', use: { ...devices['Desktop Safari'] }, testIgnore: ['dev.e2e.ts', 'domain.e2e.ts'] }
	],
	webServer: [
		serve('path', 5201),
		serve('cookie', 5202),
		serve('domain', 5203),
		serve('assets', 5204),
		serve('dev', 5205, 'dev')
	]
});
