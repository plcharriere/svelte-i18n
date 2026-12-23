// What the library knows of ICU's syntax. Used in the app to format messages and by the Vite plugin to
// check them, so it needs neither the configuration nor SvelteKit.

// Element types of the ICU AST (`TYPE` in @formatjs/icu-messageformat-parser, which
// intl-messageformat doesn't re-export).
export const LITERAL = 0;
export const NUMBER = 2;
export const DATE = 3;
export const TIME = 4;
export const SELECT = 5;
export const PLURAL = 6; // `plural` and `selectordinal`
export const TAG = 8; // `<b>…</b>`, in the messages `<T>` shows

export type AstNode = {
	type: number;
	value?: string;
	offset?: number;
	pluralType?: 'cardinal' | 'ordinal';
	options?: Record<string, { value: AstNode[] }>;
	children?: AstNode[];
};

/** The tags `<T>` shows by itself. Fixed, and without attributes: a message can't bring other HTML. */
export const PLAIN_TAGS = ['b', 'i', 'strong', 'em', 'br'];

// No `{`/`}` placeholders and no `''` escape: ICU would return the text unchanged (a lone `'` is
// literal there), so skip compiling and caching a formatter for it.
const ICU_SYNTAX_RE = /[{}]|''/;

/** Whether ICU reads anything but plain text in `message`. */
export const hasSyntax = (message: string, tags: boolean): boolean =>
	ICU_SYNTAX_RE.test(message) || (tags && message.includes('<'));

/** `d'{count}`: ICU reads an apostrophe before a brace as a quote, so the placeholder prints as is.
 *  Only after a letter: a quote that is meant comes after a space (`type '{name}' here`). */
export const QUOTED_PLACEHOLDER_RE = /\p{L}'(?=\{\s*[^\s,{}]+\s*[,}])/u;

/**
 * ICU wants tags closed and reads an apostrophe before one as a quote, which would show the tag as
 * text. Take `<br>` and `<icon/>` as HTML and Svelte do, and the apostrophe of `l'<b>été</b>` as it's
 * meant. One that follows a space still quotes: `type '<b>'`.
 */
export function prepareTags(message: string): string {
	return message
		.replace(/(?<!(?:^|[^\p{L}'])')<(?:(br)\s*\/?|([a-z][\w.-]*)\s*\/)>(?!<\/br>)/giu, (_, br, name) =>
			`<${br ?? name}></${br ?? name}>`
		)
		.replace(/(?<=\p{L})'(?=<\/?[a-z])/giu, "''");
}
