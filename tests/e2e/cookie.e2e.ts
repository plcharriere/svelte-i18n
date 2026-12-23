import type { Page } from '@playwright/test';
import { clicks, expect, hydrated, lang, open, test } from './test.ts';

test.use({ baseURL: 'http://localhost:5202' });

const cookies = async (page: Page) => (await page.context().cookies()).filter(({ name }) => name === 'lang');

test.describe('a first visit', () => {
	test.use({ locale: 'fr-CH' });

	test("follows the browser's language until the visitor chooses", async ({ page }) => {
		const response = await page.goto('/');
		expect((await response!.allHeaders()).vary).toMatch(/Cookie, Accept-Language/);
		await hydrated(page);
		await expect(page.locator('h1')).toHaveText('Bienvenue');
		expect(await cookies(page)).toEqual([]);
		await page.click('#to-en');
		await expect(page.locator('h1')).toHaveText('Welcome');
		await page.reload();
		await expect(page.locator('h1')).toHaveText('Welcome');
	});
});

test('setLocale() switches in place and keeps the choice, with the configured cookie', async ({ page }) => {
	await open(page, '/about');
	await page.click('#to-ar');
	await expect(page.locator('h1')).toHaveText('من نحن');
	await expect(page).toHaveURL('/about');
	expect(await lang(page)).toBe('ar rtl');
	expect(await clicks(page)).toBe('1');
	const [cookie] = await cookies(page);
	expect(cookie).toMatchObject({ value: 'ar', path: '/', sameSite: 'Strict', secure: false });
	expect(cookie.expires - Date.now() / 1000).toBeGreaterThan(60 * 55);
	expect(cookie.expires - Date.now() / 1000).toBeLessThanOrEqual(60 * 60);
	await page.click('#home');
	await expect(page.locator('h1')).toHaveText('مرحبا');
});

test('?lang= switches, sets the same cookie, and leaves the URL at the next switch', async ({ page }) => {
	await open(page, '/about?lang=fr&x=1');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	expect((await cookies(page))[0]).toMatchObject({ value: 'fr', path: '/', sameSite: 'Strict', httpOnly: false });
	await page.click('#to-en');
	await expect(page.locator('h1')).toHaveText('About us');
	await expect(page).toHaveURL('/about?x=1');
});

test('a switch reaches the other tabs, and only those it changes', async ({ page, context }) => {
	await open(page, '/about');
	const other = await context.newPage();
	await open(other, '/?lang=en');
	await page.click('#to-fr');
	await expect(other.locator('h1')).toHaveText('Bienvenue');
	await expect(other).toHaveURL('/');
	expect(await clicks(other)).toBe('1');

	// The same locale again: the other tab already shows it.
	const requests: string[] = [];
	other.on('request', (request) => requests.push(request.url()));
	const done = page.waitForResponse(/__data\.json/);
	await page.click('#to-fr');
	await done;
	await other.waitForTimeout(300);
	expect(requests).toEqual([]);
});
