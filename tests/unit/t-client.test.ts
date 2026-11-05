import { describe, expect, it, vi } from 'vitest';
import { setClientLocaleAccessor } from '../../src/lib/active-locale.ts';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { t } from '../../src/lib/t.svelte.ts';

describe('t() in the browser before <I18n /> has set up', () => {
	it('returns "" without missing-key diagnostics (no throw in strict mode)', () => {
		let code: string | undefined;
		setClientLocaleAccessor(() => code);
		setCurrentConfig(
			normalizeConfig({ mode: 'path', strict: true, defaultLocale: 'en', locales: { en: {} } })
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(t('home.tagline')).toBe('');
		expect(warn).not.toHaveBeenCalled();
		// Once set up, the same lookup reports for real.
		code = 'en';
		expect(() => t('home.tagline')).toThrow(/missing-key/);
	});
});
