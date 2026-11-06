// Stand-in for SvelteKit's `$app/state`: tests set `page.data` to drive <I18n />.
export const page = $state<{ data: Record<string, unknown>; url: URL }>({
	data: {},
	url: new URL('http://localhost/')
});
