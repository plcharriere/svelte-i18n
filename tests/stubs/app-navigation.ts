// Stand-in for SvelteKit's `$app/navigation` (only resolvable inside a SvelteKit build). Tests
// override it with vi.mock(); the alias in vitest.config.ts makes static and dynamic imports from
// src/ resolve to this same module, so those mocks apply everywhere.
export const beforeNavigate = (): void => {};
export const goto = async (_url: string | URL, _opts?: unknown): Promise<void> => {};
export const invalidateAll = async (): Promise<void> => {};
