// Stand-in for SvelteKit's `$app/paths`: an app without `paths.base`. Tests of a base path build
// their config with `{ ...normalizeConfig(…), base: '/app' }`.
export const resolve = (id: string): string => (id.startsWith('/') ? id : `/${id}`);
export const asset = (file: string): string => `/${file.replace(/^\//, '')}`;
