export const load = async ({ fetch, url }) => ({
	plain: await (await fetch('/api/title')).text(),
	same: await (await fetch('/api/title' + url.search)).text()
});
