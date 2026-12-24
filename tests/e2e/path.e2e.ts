import { clicks, expect, hydrated, lang, open, test } from './test.ts';

test.use({ baseURL: 'http://localhost:5201' });

const path = (url: string) => new URL(url).pathname + new URL(url).search;

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('pages, links and forms work in the locale of the URL', async ({ page }) => {
		await page.goto('/fr');
		await expect(page.locator('h1')).toHaveText('Bienvenue');
		await page.click('#about');
		await expect(page).toHaveURL('/fr/about');
		await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
		await page.goto('/fr/form');
		await page.click('#plain');
		await expect(page.locator('#message')).toHaveText('Envoyé');
		await page.click('#plain-leave');
		await expect(page).toHaveURL('/fr/about');
	});
});

test('the server gives the language, the direction and the SEO links', async ({ request }) => {
	const html = await (await request.get('/ar/about')).text();
	expect(html).toContain('<html lang="ar" dir="rtl">');
	expect(html).toMatch(/<link rel="canonical" href="http:\/\/localhost:5201\/ar\/about"/);
	expect(html.match(/hreflang="[^"]+"/g)!.sort()).toEqual(
		['ar', 'en', 'en-GB', 'fr', 'x-default'].map((code) => `hreflang="${code}"`)
	);
	const redirect = await request.get('/en/about?a=1', { maxRedirects: 0 });
	expect([redirect.status(), redirect.headers().location]).toEqual([301, '/about?a=1']);
	expect((await request.get('/de/about')).status()).toBe(404);
});

test('a page ships the texts it uses, and the unused ones are nowhere', async ({ page, request }) => {
	const html = await (await request.get('/fr/about')).text();
	expect(html).toContain('Qui sommes-nous');
	expect(html).not.toContain('Bienvenue');
	const files: string[] = [];
	page.on('response', async (response) => {
		if (response.url().endsWith('.js')) files.push(await response.text());
	});
	await open(page, '/fr/about');
	await page.click('#home');
	await expect(page.locator('h1')).toHaveText('Bienvenue');
	expect(files.length).toBeGreaterThan(3);
	expect(files.join()).not.toMatch(/UNUSED|Qui sommes-nous/);
});

test("the layout's texts are sent once per language", async ({ page }) => {
	const received: string[] = [];
	page.on('response', async (response) => {
		if (response.url().includes('__data.json')) received.push(await response.text());
	});
	const lastData = async (count: number) => {
		await expect(() => expect(received).toHaveLength(count)).toPass();
		return received[count - 1];
	};
	await open(page, '/fr');
	await page.click('#about');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	expect(await lastData(1)).toContain('Qui sommes-nous');
	expect(received[0]).not.toContain('Accueil');
	await expect(page.locator('#home')).toHaveText('Accueil');

	await page.click('#to-ar');
	await expect(page.locator('h1')).toHaveText('من نحن');
	expect(await lastData(2)).toContain('الرئيسية');
	await expect(page.locator('#home')).toHaveText('الرئيسية');

	await page.click('#to-fr');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	expect(await lastData(3)).not.toContain('Accueil');
	await expect(page.locator('#home')).toHaveText('Accueil');
	expect(await clicks(page)).toBe('1');
});

test("a page given another browser's data, by a cache, gets its texts by reloading", async ({ page, request }) => {
	const data = await (await request.get('/ar/about/__data.json')).text();
	const id = /\{"id":\d+,"dictionaries":\d+\},"(\w+)"/.exec(data)![1];
	await page.route('**/__data.json*', async (route) => {
		await route.continue({ headers: { ...route.request().headers(), 'x-svelte-i18n-held': id } });
	});
	await open(page, '/fr/about');
	await page.click('#to-ar');
	await expect(page.locator('#home')).toHaveText('الرئيسية');
	await expect(page.locator('h1')).toHaveText('من نحن');
	await expect(page).toHaveURL('/ar/about');
	await expect(page.locator('#click')).toHaveText('0');
});

test('a date reads the same on the server and in the browser', async ({ page, request }) => {
	const html = await (await request.get('/en-GB')).text();
	expect(html).toContain('5 Nov 2026');
	expect(html).toContain('Colour');
	expect(html).toContain('Welcome');
	await open(page, '/en-GB');
	await expect(page.locator('#date')).toHaveText('5 Nov 2026');
});

test('navigating stays in the locale, without a reload', async ({ page }) => {
	await open(page, '/fr');
	await page.click('#about');
	await expect(page).toHaveURL('/fr/about');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	expect(await clicks(page)).toBe('1');
	await page.goBack();
	await expect(page.locator('h1')).toHaveText('Bienvenue');
	expect(await clicks(page)).toBe('1');
});

test('setLocale() switches in place, keeping the scroll, the focus and the state', async ({ page }) => {
	await open(page, '/fr/about?x=1');
	await page.locator('#bottom').scrollIntoViewIfNeeded();
	const scroll = await page.evaluate(() => scrollY);
	expect(scroll).toBeGreaterThan(500);
	await page.evaluate(() => {
		document.getElementById('home')!.focus({ preventScroll: true });
		document.getElementById('to-ar')!.click();
	});
	await expect(page.locator('h1')).toHaveText('من نحن');
	await expect(page).toHaveURL('/ar/about?x=1');
	expect(await lang(page)).toBe('ar rtl');
	expect(await page.evaluate(() => document.activeElement?.id)).toBe('home');
	// The browser moves by a few pixels when the texts above change height.
	expect(Math.abs((await page.evaluate(() => scrollY)) - scroll)).toBeLessThan(50);
	await expect(page.locator('#home')).toHaveAttribute('href', '/ar');
	await expect(page.locator('#loading')).toHaveText('false');
	expect(await clicks(page)).toBe('1');
});

test('setLocale() to the default locale goes to the unprefixed URL', async ({ page }) => {
	await open(page, '/fr/about');
	const requests: string[] = [];
	page.on('request', (request) => requests.push(path(request.url())));
	await page.click('#to-en');
	await expect(page.locator('h1')).toHaveText('About us');
	await expect(page).toHaveURL('/about');
	await expect(page.locator('#home')).toHaveAttribute('href', '/');
	// Taken for a stray goto(), it would first be sent back to `/fr/about`.
	expect(requests.filter((url) => url.startsWith('/fr'))).toEqual([]);
	await page.goBack();
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	await expect(page).toHaveURL('/fr/about');
});

test('links are localized when the page is ready, when they appear and when they change', async ({ page }) => {
	await open(page, '/fr/links');
	const href = (id: string) => page.locator(`#${id}`).getAttribute('href');
	const all = async (...ids: string[]) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await href(id)])));
	expect(await all('static', 'dynamic', 'query', 'svg', 'named', 'file', 'external', 'absolute', 'hash')).toEqual({
		static: '/fr/about',
		dynamic: '/fr/about',
		query: '/fr/about?a=1&b=2#c',
		svg: '/fr/about',
		named: '/ar/about',
		file: '/about',
		external: '/about',
		absolute: 'https://example.com/about',
		hash: '#show'
	});
	await page.click('#show');
	await expect(page.locator('#late')).toHaveAttribute('href', '/fr/about');
	await expect(page.locator('#late-form')).toHaveAttribute('action', '/fr/form');
	await expect(page.locator('#late-button')).toHaveAttribute('formaction', '/fr/form?/other');
	await page.click('#change');
	await expect(page.locator('#dynamic')).toHaveAttribute('href', '/fr/form');
	// Set by the page to another locale's URL: left as it is.
	await page.click('#own');
	await expect(page.locator('#arabic')).toHaveAttribute('href', '/ar/about');
	await page.click('#to-ar');
	await expect(page.locator('#late')).toHaveAttribute('href', '/ar/about');
	await expect(page.locator('#dynamic')).toHaveAttribute('href', '/ar/form');
	await page.click('#to-en');
	await expect(page.locator('#late')).toHaveAttribute('href', '/about');
	await expect(page.locator('#late-form')).toHaveAttribute('action', '/form');
});

test('forms and their redirects stay in the locale', async ({ page }) => {
	await open(page, '/fr/form');
	await page.click('#enhanced');
	await expect(page.locator('#message')).toHaveText('Envoyé');
	expect(await clicks(page)).toBe('1');
	await page.click('#enhanced-leave');
	await expect(page).toHaveURL('/fr/about');
	expect(await clicks(page)).toBe('1');
});

test("goto(): ours, SvelteKit's, and shallow routing", async ({ page }) => {
	await open(page, '/fr/goto');
	await page.click('#ours');
	await expect(page).toHaveURL('/fr/about?a=1');
	// `replace: true` was kept: there's no `/fr/goto` to go back to.
	expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(2);

	await open(page, '/fr/goto');
	await page.click('#kit');
	await expect(page).toHaveURL('/fr/about?a=1');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');

	await open(page, '/fr/goto');
	await page.click('#shallow');
	await expect(page.locator('#photo')).toHaveText('1');
	await expect(page).toHaveURL('/fr/goto?photo=1');
	// The app's own choice of URL, for a page that isn't loaded: nothing to localize.
	await page.click('#shallow-path');
	await expect(page).toHaveURL('/about');
	await expect(page.locator('h1')).toHaveText('Aller');
	await expect(page.locator('#photo')).toHaveText('1');
});

test('redirects from loads stay in the locale, on a first visit and in the app', async ({ page }) => {
	await open(page, '/fr/moved');
	await expect(page).toHaveURL('/fr/about');
	await page.evaluate(() => {
		const link = Object.assign(document.createElement('a'), { href: '/moved', id: 'moved', textContent: 'x' });
		document.querySelector('nav')!.append(link);
	});
	await page.click('#home');
	await expect(page).toHaveURL('/fr');
	await page.click('#moved');
	await expect(page).toHaveURL('/fr/about');
	expect(await clicks(page)).toBe('1');
});

test('translator() gives universal loads the locale of the page being loaded', async ({ page }) => {
	await open(page, '/fr/load');
	await expect(page.locator('h1')).toHaveText('Chargé');
	await page.click('#to-ar');
	await expect(page.locator('h1')).toHaveText('محمل');
	await page.click('#to-en');
	await expect(page.locator('h1')).toHaveText('Loaded');
});

test('<T> hydrates, updates in place and follows the locale', async ({ page, request }) => {
	const html = await (await request.get('/fr/rich')).text();
	expect(html.replace(/<!--.*?-->/g, '')).toContain('acceptez l\'<a href="/fr/about" data-i18n-href="/about">accord</a>');
	await open(page, '/fr/rich');
	const text = page.locator('#rich');
	await expect(text).toHaveText("Pour acheter 1 article, acceptez l'accord.Merci");
	await expect(text.locator('b, br, svg')).toHaveCount(3);
	const link = await text.locator('a').elementHandle();
	await page.click('#more');
	await expect(text.locator('b')).toHaveText('2 articles');
	expect(await link!.evaluate((a) => a.isConnected)).toBe(true);
	await page.click('#to-en');
	await expect(text).toHaveText('Accept the terms to buy 2 items.Thanks');
	await text.locator('a').click();
	await expect(page).toHaveURL('/about');
});

test('unknown pages are translated, and can switch', async ({ page, console }) => {
	const response = await page.goto('/fr/nowhere');
	expect(response!.status()).toBe(404);
	await hydrated(page);
	await expect(page.locator('h1')).toHaveText('404 Pas ici');
	await page.click('#to-ar');
	await expect(page).toHaveURL('/ar/nowhere');
	await expect(page.locator('h1')).toHaveText('404 ليس هنا');
	await hydrated(page);
	await page.click('#to-en');
	await expect(page).toHaveURL('/nowhere');
	await expect(page.locator('h1')).toHaveText('404 Not here');
	await hydrated(page);
	await page.click('#to-fr');
	await expect(page).toHaveURL('/fr/nowhere');
	await hydrated(page);
	await page.click('#about');
	await expect(page.locator('h1')).toHaveText('Qui sommes-nous');
	console.splice(0, Infinity, ...console.filter((message) => !message.includes('404')));
});
