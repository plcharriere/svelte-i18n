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

const noticed = new Set<string>();

/** Advice about the setup: said once per process (per `subject`, if given), and never an error, even
 *  in strict mode. */
export function notice(code: string, message: string, subject = ''): void {
	const said = code + subject;
	if (noticed.has(said) || peekCurrentConfig()?.warnings === false) return;
	noticed.add(said);
	console.warn(`[svelte-i18n] ${code}: ${message}`);
}

// Per-render diagnostics (missing key, fallback, missing param…) are reported once per key. Keys can
// come from request input (``t(`errors.${code}`)``), so each code's set is capped instead of growing
// for the lifetime of the process.
const MAX_REPORTED_KEYS = 1000;
const reported = new Map<string, Set<string>>();
const capped = new Set<string>();

/**
 * `warn()` once per `code` + `key`. The key is marked only after `warn()` returns: in strict mode
 * it throws, and must keep throwing on every occurrence. Past the cap, one notice, then silence.
 */
export function warnOnce(code: string, key: string, message: string): void {
	const config = peekCurrentConfig();
	if (config && config.warnings === false && !config.strict) return;
	let seen = reported.get(code);
	if (!seen) reported.set(code, (seen = new Set()));
	if (seen.has(key) || capped.has(code)) return;
	if (seen.size >= MAX_REPORTED_KEYS) {
		capped.add(code);
		warn(code, `More than ${MAX_REPORTED_KEYS} distinct keys reported; further "${code}" warnings are suppressed.`);
		return;
	}
	warn(code, message);
	seen.add(key);
}

export function clearReportedWarnings(): void {
	reported.clear();
	capped.clear();
	noticed.clear();
}
