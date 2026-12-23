import type { Dictionary, TypedMessageBrand } from './types.ts';
import { notice, warn } from './warnings.ts';

export function schema<T extends Dictionary>(obj: T): T {
	if (import.meta.env?.DEV) validateSchemaKeys(obj);
	return obj;
}

export function typed<T = Record<string, unknown>>(
	message: string
): TypedMessageBrand<T> {
	return message as TypedMessageBrand<T>;
}

// `d'{count}`: ICU reads an apostrophe before a brace as a quote, so the placeholder prints as is.
// Only after a letter: a quote that is meant comes after a space (`type '{name}' here`).
const QUOTED_PLACEHOLDER_RE = /\p{L}'(?=\{\s*[^\s,{}]+\s*[,}])/u;

function validateSchemaKeys(obj: unknown, path: string[] = []): void {
	if (!obj || typeof obj !== 'object') return;
	for (const key of Object.keys(obj as Record<string, unknown>)) {
		if (key.includes('.')) {
			warn(
				'dotted-schema-key',
				`Dotted property "${key}" at path "${[...path, key].join('.')}" is invalid. Use nested objects instead.`
			);
		}
		const value = (obj as Record<string, unknown>)[key];
		if (value && typeof value === 'object') {
			validateSchemaKeys(value, [...path, key]);
		} else if (typeof value === 'string' && QUOTED_PLACEHOLDER_RE.test(value)) {
			const name = [...path, key].join('.');
			notice(
				'quoted-placeholder',
				`"${name}" has an apostrophe right before a placeholder, which ICU ` +
					`reads as a quote: the placeholder is shown as text. Use ’ or double it (''): ${value}`,
				name + value
			);
		}
	}
}
