import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clicks, expect, open, test } from './test.ts';

test.use({ baseURL: 'http://localhost:5205' });
test.describe.configure({ mode: 'serial' });
test.setTimeout(30_000);

const source = (path: string, app = '.apps/dev') => fileURLToPath(new URL(`${app}/src/${path}`, import.meta.url));
const edited = new Set<string>();
function edit(path: string, from: string, to: string): void {
	const text = readFileSync(source(path), 'utf8');
	expect(text).toContain(from);
	edited.add(path);
	writeFileSync(source(path), text.replace(from, to));
}
test.afterEach(() => {
	for (const path of edited) copyFileSync(source(path, 'app'), source(path));
});

test('an edited text and a newly used key show up without a reload', async ({ page }) => {
	await open(page, '/fr/about');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	edit('locales/fr.ts', 'Qui sommes-nous', 'À notre sujet');
	await expect(page.locator('h1')).toHaveText('À notre sujet');
	edit('routes/about/+page.svelte', "<h1>{t('about.title')}</h1>", "<h1>{t('about.title')} {t('unused.text')}</h1>");
	await expect(page.locator('h1')).toHaveText('À notre sujet UNUSED-FR');
	expect(await clicks(page)).toBe('1');
});
