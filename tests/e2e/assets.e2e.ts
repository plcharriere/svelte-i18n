import { clicks, expect, open, test } from './test.ts';

test.use({ baseURL: 'http://localhost:5204' });

test('works under a base path, with texts in static files and async rendering', async ({ page }) => {
	await open(page, '/app/fr');
	await expect(page.locator('h1')).toHaveText('Bienvenue');
	await expect(page.locator('#about')).toHaveAttribute('href', '/app/fr/about');
	await page.click('#to-ar');
	await expect(page).toHaveURL('/app/ar');
	await expect(page.locator('h1')).toHaveText('مرحبا');
	await page.click('#about');
	await expect(page).toHaveURL('/app/ar/about');
	await expect(page.locator('h1')).toHaveText('من نحن');
	await page.click('#to-en');
	await expect(page).toHaveURL('/app/about');
	await expect(page.locator('h1')).toHaveText('About us');
	expect(await clicks(page)).toBe('1');
});

test('goto(), redirects and <T>, there too', async ({ page }) => {
	await open(page, '/app/fr/goto');
	await page.click('#ours');
	await expect(page).toHaveURL('/app/fr/about?a=1');
	await open(page, '/app/fr/moved');
	await expect(page).toHaveURL('/app/fr/about');
	await open(page, '/app/fr/rich');
	await page.click('#more');
	await expect(page.locator('#rich b')).toHaveText('2 articles');
	await expect(page.locator('#rich')).toHaveText("Pour acheter 2 articles, acceptez l'accord.Merci");
});

test('prerendered pages are complete, in each language', async ({ request }) => {
	for (const [url, title, lang] of [
		['/app/about', 'About us', 'en'],
		['/app/fr/about', 'Qui sommes-nous', 'fr'],
		['/app/ar/about', 'من نحن', 'ar']
	]) {
		const html = await (await request.get(url)).text();
		expect(html).toContain(`<html lang="${lang}"`);
		expect(html).toContain(title);
		expect(html).toContain(`<link rel="canonical" href="http://localhost:5204${url}"`);
	}
});
