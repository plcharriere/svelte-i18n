import { peekCurrentConfig } from './config.ts';

export function warn(code: string, message: string): void {
	const formatted = `[svelte-i18n] ${code}: ${message}`;
	const config = peekCurrentConfig();
	if (config?.strict) {
		throw new Error(formatted);
	}
	// `warnings: false` silences dev diagnostics for configs where they're noise, not signal — e.g. a
	// multi-tenant CMS whose per-field fallback-to-default is the designed behavior on every render.
	if (config && config.warnings === false) return;
	if (typeof console !== 'undefined') {
		console.warn(formatted);
	}
}
