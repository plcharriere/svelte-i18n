// Stand-in for SvelteKit's `$app/state`: tests set `page` and `navigating` to drive <I18n />.
export const page = $state<{ data: Record<string, unknown>; url: URL; route: { id: string | null } }>({
	data: {},
	url: new URL('http://localhost/'),
	route: { id: '/' }
});
export const navigating = $state<{
	to: { url: URL; route: { id: string | null } } | null;
	complete: Promise<void> | null;
}>({ to: null, complete: null });
