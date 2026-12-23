import { expect, hydrated, lang, open, test } from './test.ts';

test('each domain has its language, and setLocale() goes to the other one', async ({ page }) => {
	await open(page, 'http://fr.test:5203/about?x=1');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	await page.click('#to-en');
	await expect(page).toHaveURL('http://en.test:5203/about?x=1');
	await expect(page.locator('h1')).toHaveText('About us');
	await hydrated(page);
	await page.goBack();
	await expect(page).toHaveURL('http://fr.test:5203/about?x=1');
	await expect(page.locator('#loading')).toHaveText('false');
});

test('on localhost, each language has its address without configuration', async ({ page }) => {
	await open(page, 'http://localhost:5203/about');
	await expect(page.locator('h1')).toHaveText('About us');
	await page.click('#to-fr');
	await expect(page).toHaveURL('http://fr.localhost:5203/about');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	await hydrated(page); // another host, so another page to load
	await page.click('#to-en');
	await expect(page).toHaveURL('http://en.localhost:5203/about');
	await hydrated(page);
	await open(page, 'http://ar.localhost:5203/');
	await expect(page.locator('h1')).toHaveText('مرحبا');
	expect(await lang(page)).toBe('ar rtl');
});
