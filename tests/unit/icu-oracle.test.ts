import IntlMessageFormat from 'intl-messageformat';
import { expect, it, vi } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearIcuCache, formatMessage } from '../../src/lib/icu.ts';
import { clearReportedWarnings } from '../../src/lib/warnings.ts';

// Oracle test: the params formatMessage reports as missing must be exactly the ones
// intl-messageformat itself asks for, branch by branch, and the output must match.
function rng(seed: number) {
	return () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 0x100000000;
	};
}

it('missing params match what intl-messageformat needs', () => {
	setCurrentConfig(normalizeConfig({ defaultLocale: 'en', locales: { en: {}, ar: {}, fr: {} } }));
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const failures: string[] = [];
	let withMissing = 0;
	for (let seed = 1; seed <= 3000 && failures.length < 4; seed++) {
		const rand = rng(seed);
		const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
		const id = () => Math.floor(rand() * 3);
		const part = (depth: number): string => {
			const r = rand();
			if (r < 0.25 || depth > 2) return pick(['text ', "it''s ", 'a # b ', '']) + (rand() < 0.5 ? `{v${id()}} ` : '');
			if (r < 0.35) return `{n${id()}, number} `;
			if (r < 0.42) return `{d${id()}, date, short} `;
			if (r < 0.72) {
				const keys = ['other', ...['=0', '=1', 'zero', 'one', 'two', 'few', 'many'].filter(() => rand() < 0.4)];
				const kind = rand() < 0.2 ? 'selectordinal' : 'plural';
				const offset = kind === 'plural' && rand() < 0.2 ? ' offset:1' : '';
				return `{n${id()}, ${kind},${offset} ${keys.map((k) => `${k} {${part(depth + 1)}}`).join(' ')}} `;
			}
			const keys = ['other', ...['a', 'b'].filter(() => rand() < 0.6)];
			return `{s${id()}, select, ${keys.map((k) => `${k} {${part(depth + 1)}}`).join(' ')}} `;
		};
		const message = part(0) + part(0);
		const locale = pick(['en', 'ar', 'fr']);
		const params: Record<string, unknown> = {};
		for (let i = 0; i < 3; i++) {
			if (rand() < 0.6) params[`v${i}`] = pick(['x', 'yy', undefined]);
			if (rand() < 0.6) params[`n${i}`] = pick([0, 1, 2, 3, 11, 100, '1']);
			if (rand() < 0.6) params[`s${i}`] = pick(['a', 'b', 'c']);
			if (rand() < 0.6) params[`d${i}`] = new Date(2026, 0, 5);
		}

		// Oracle: ask the library, one missing value at a time.
		let fmt: IntlMessageFormat;
		try {
			fmt = new IntlMessageFormat(message, locale, undefined, { ignoreTag: true });
		} catch {
			continue; // the generator made an invalid message
		}
		const given: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(params)) if (v !== undefined) given[k] = v;
		const needed = new Set<string>();
		let dateMissing = false;
		let expected = '';
		for (let guard = 0; guard < 20; guard++) {
			try {
				expected = String(fmt.format(given));
				break;
			} catch (e) {
				const name = /variable "([^"]+)" was not provided/.exec((e as Error).message)?.[1];
				if (!name) throw e;
				needed.add(name);
				if (name[0] === 'd') dateMissing = true;
				given[name] = name[0] === 'n' ? 0 : name[0] === 'd' ? new Date(0) : '';
			}
		}
		if (dateMissing) expected = '';

		clearIcuCache();
		clearReportedWarnings();
		warn.mockClear();
		const got = formatMessage(locale, message, params, { key: 'k' });
		const reported = new Set(
			warn.mock.calls.map((c) => /Missing param "([^"]+)"/.exec(String(c[0]))?.[1]).filter(Boolean) as string[]
		);
		if (needed.size) withMissing++;
		const same = needed.size === reported.size && [...needed].every((n) => reported.has(n));
		if (!same || got !== expected) {
			failures.push(
				`seed ${seed} [${locale}] ${message}\n  params ${JSON.stringify(params)}\n  needed ${[...needed]} reported ${[...reported]}\n  expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}`
			);
		}
	}
	warn.mockRestore();
	expect(withMissing).toBeGreaterThan(1000); // the generator does exercise missing params
	expect(failures).toEqual([]);
}, 60000);
