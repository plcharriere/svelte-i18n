// Reactive marker for "the active config object changed" (a multi-tenant page shipped a different
// tenant config, or a page without one switched back to the singleton). `getCurrentConfig()` reads
// it so every `t()` / `getLocales()` / `getCurrentLocale()` call in a mounted component re-runs
// when the config underneath it changes, even if the locale code stays the same.
let version = $state(0);

export function trackConfigVersion(): void {
	void version;
}

export function bumpConfigVersion(): void {
	version++;
}

/** @internal exported for tests */
export function getConfigVersion(): number {
	return version;
}
