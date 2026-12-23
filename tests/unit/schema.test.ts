import { beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, typed } from '../../src/lib/schema.ts';
import { clearReportedWarnings } from '../../src/lib/warnings.ts';

beforeEach(() => {
	vi.restoreAllMocks();
});

describe('schema()', () => {
	it('returns the passed-in object unchanged (runtime no-op)', () => {
		const input = { a: 'A', nested: { b: 'B' } };
		expect(schema(input)).toBe(input);
	});

	it('does not warn for nested objects with non-dotted keys', () => {
		const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		schema({
			home: { title: 'Home', body: 'body' },
			deeply: { nested: { thing: { x: 'y' } } }
		});
		expect(spy).not.toHaveBeenCalled();
	});

	it('points out an apostrophe that turns a placeholder into text, once per key', () => {
		clearReportedWarnings();
		const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		schema({ ok: "l’{name}, l''{name}, it's {name}, a '{literal}'", plain: "don't" });
		expect(spy).not.toHaveBeenCalled();
		const broken = {
			cart: { more: "Plus d'{count} articles" },
			a: "l'{n, number}",
			b: "C'est l'{name}'s",
			c: "d'{prénom}",
			d: "d'{first-name}"
		};
		schema(broken);
		schema(broken);
		expect(spy.mock.calls.map((c) => /quoted-placeholder: "([\w.]+)"/.exec(String(c[0]))?.[1])).toEqual([
			'cart.more', 'a', 'b', 'c', 'd'
		]);
	});

	it('does not warn for string values containing dots', () => {
		const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		schema({ key: 'a value with a dot . inside is fine' });
		expect(spy).not.toHaveBeenCalled();
	});
});

describe('typed()', () => {
	it('returns the message string identity', () => {
		const original = 'Hello {name}';
		expect(typed<{ name: string }>(original)).toBe(original);
	});
});
