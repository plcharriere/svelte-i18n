import { test as base, expect, type Page } from '@playwright/test';

/** Every test also fails on an uncaught error or on anything the page logs as a warning or an error,
 *  such as a hydration mismatch or one of the library's own warnings. */
export const test = base.extend<{ console: string[] }>({
	console: [
		async ({ context }, use) => {
			const messages: string[] = [];
			context.on('console', (message) => {
				if (['warning', 'error'].includes(message.type())) messages.push(message.text());
			});
			context.on('weberror', (error) => messages.push(String(error.error())));
			await use(messages);
			expect(messages, 'console').toEqual([]);
		},
		{ auto: true }
	]
});
export { expect };

/** Open a page and wait until it's interactive. */
export async function open(page: Page, url: string): Promise<void> {
	await page.goto(url);
	await hydrated(page);
}

export async function hydrated(page: Page): Promise<void> {
	await expect(async () => {
		const before = Number(await page.locator('#click').textContent());
		await page.click('#click');
		await expect(page.locator('#click')).toHaveText(String(before + 1), { timeout: 100 });
	}).toPass();
}

/** The state of the layout, which a reload would lose. */
export const clicks = (page: Page) => page.locator('#click').textContent();

export const lang = (page: Page) =>
	page.evaluate(() => `${document.documentElement.lang} ${document.documentElement.dir}`);
