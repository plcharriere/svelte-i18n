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

/** A link of the page's own. */
async function appendLink(page: Page, href: string) {
	await page.evaluate((href) => {
		document.querySelector('#added')?.remove();
		const link = Object.assign(document.createElement('a'), { id: 'added', href, textContent: 'added' });
		document.querySelector('nav')!.append(link);
	}, href);
}

/** The same, preloaded on hover as SvelteKit's template does. */
async function addLink(page: Page, href: string) {
	await appendLink(page, href);
	await page.locator('#added').evaluate((link) => (link.dataset.sveltekitPreloadData = 'hover'));
	const preloaded = page.waitForResponse(/__data\.json/);
	await page.hover('#added');
	await preloaded;
}

test('a link to another language switches when it is followed, not when it is hovered', async ({ page }) => {
	await open(page, '/');
	await addLink(page, '/about?lang=fr');
	expect(await cookies(page)).toEqual([]);
	await page.reload();
	await expect(page.locator('h1')).toHaveText('Welcome');

	await hydrated(page);
	await addLink(page, '/about?lang=fr');
	await page.click('#added');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	expect((await cookies(page))[0]).toMatchObject({ value: 'fr', path: '/', sameSite: 'Strict', secure: false });
	await page.click('#home');
	await expect(page.locator('h1')).toHaveText('Bienvenue');
	await expect(page).toHaveURL('/');
	expect(await clicks(page)).toBe('1');
});

test('a link to another language keeps it through a redirect, and in the requests of loads', async ({ page }) => {
	await open(page, '/');
	await addLink(page, '/moved?lang=ar');
	await page.click('#added');
	await expect(page).toHaveURL('/about');
	await expect(page.locator('h1')).toHaveText('من نحن');
	expect((await cookies(page))[0].value).toBe('ar');

	await addLink(page, '/fetched?lang=fr');
	expect((await cookies(page))[0].value).toBe('ar');
	await page.click('#added');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous / Qui sommes-nous');
	expect((await cookies(page))[0].value).toBe('fr');
});

test('a link to another language works when its page redirects back to this one', async ({ page }) => {
	for (const from of ['/about', '/about?x=1']) {
		await page.context().clearCookies();
		await open(page, from);
		await expect(page.locator('h1')).toHaveText('About us');
		await appendLink(page, '/moved?lang=ar');
		await page.click('#added');
		await expect(page.locator('h1')).toHaveText('من نحن');
		await expect(page).toHaveURL('/about');
		expect(await clicks(page)).toBe('1');
	}
});

test('a link to another language also changes the texts of server loads that would not run again', async ({ page }) => {
	await open(page, '/item/1');
	await expect(page.locator('#served')).toHaveText('About us');
	await appendLink(page, '/item/1?lang=fr');
	await page.click('#added');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous 1');
	await expect(page.locator('#served')).toHaveText('Qui sommes-nous');
	await expect(page).toHaveURL('/item/1?lang=fr');
	expect(await clicks(page)).toBe('1');
});

test('a change of the query alone asks the server for nothing', async ({ page }) => {
	const canonical = page.locator('link[rel=canonical]');
	const requests: string[] = [];
	page.on('request', (request) => request.url().includes('__data.json') && requests.push(request.url()));
	await open(page, '/item/1');
	await appendLink(page, '/item/1?sort=price');
	await page.click('#added');
	await expect(page.locator('h1')).toHaveText('About us 1 price');
	expect(requests).toEqual([]);

	await appendLink(page, '/item/2?sort=price');
	await page.click('#added');
	await expect(page.locator('h1')).toHaveText('About us 2 price');
	await expect(canonical).toHaveAttribute('href', /\/item\/2$/);
	expect(requests).toHaveLength(1);
	expect(await clicks(page)).toBe('1');
});

test('a switch made while a page is loading applies to that page', async ({ page }) => {
	const { promise: switching, resolve: arrive } = Promise.withResolvers<void>();
	await page.route('**/about/__data.json*', async (route) => {
		const response = await route.fetch();
		await switching;
		await route.fulfill({ response });
	}, { times: 1 });
	await open(page, '/');
	const asked = page.waitForRequest(/about\/__data\.json/);
	await page.click('#about');
	await asked;
	await page.click('#to-ar');
	await expect(page.locator('#loading')).toHaveText('true');
	arrive();
	await expect(page).toHaveURL('/about');
	await expect(page.locator('h1')).toHaveText('من نحن');
	await expect(page.locator('#loading')).toHaveText('false');
	expect(await clicks(page)).toBe('1');
});

test('unknown pages switch too, in this tab and the others', async ({ page, context, console }) => {
	await open(page, '/nowhere?lang=fr');
	await expect(page.locator('h1')).toHaveText('404 Pas ici');
	const other = await context.newPage();
	await open(other, '/nowhere');
	await page.click('#to-ar');
	await expect(page.locator('h1')).toHaveText('404 ليس هنا');
	await expect(page).toHaveURL('/nowhere');
	await expect(other.locator('h1')).toHaveText('404 ليس هنا');
	await hydrated(page);
	await page.click('#to-en');
	await expect(page.locator('h1')).toHaveText('404 Not here');
	console.splice(0, Infinity, ...console.filter((message) => !message.includes('404')));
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
