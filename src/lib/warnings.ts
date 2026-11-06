import { peekCurrentConfig } from './config.ts';

export function warn(code: string, message: string): void {
	const formatted = `[svelte-i18n] ${code}: ${message}`;
	const config = peekCurrentConfig();
	if (config?.strict) {
		throw new Error(formatted);
	}
	// `warnings: false` silences diagnostics where they're noise rather than signal, e.g. content
	// that is partially translated on purpose and falls back to the default on every render.
	if (config && config.warnings === false) return;
	if (typeof console !== 'undefined') {
		console.warn(formatted);
	}
}

// Per-render diagnostics (missing key, fallback, missing param…) are reported once per key. Keys can
// come from request input (``t(`errors.${code}`)``), so each code's set is capped instead of growing
// for the lifetime of the process.
const MAX_REPORTED_KEYS = 1000;
const reported = new Map<string, Set<string>>();

/**
 * `warn()` once per `code` + `key`. The key is marked only after `warn()` returns: in strict mode
 * it throws, and must keep throwing on every occurrence. Past the cap, one notice, then silence.
 */
export function warnOnce(code: string, key: string, message: string): void {
	let seen = reported.get(code);
	if (!seen) {
		seen = new Set();
		reported.set(code, seen);
	}
	if (seen.has(key)) return;
	if (seen.size >= MAX_REPORTED_KEYS) {
		if (seen.size === MAX_REPORTED_KEYS) {
			warn(
				code,
				`More than ${MAX_REPORTED_KEYS} distinct keys reported; further "${code}" warnings are suppressed.`
			);
			seen.add('\u0000overflow');
		}
		return;
	}
	warn(code, message);
	seen.add(key);
}

export function clearReportedWarnings(): void {
	reported.clear();
}
