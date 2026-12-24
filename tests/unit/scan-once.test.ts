import { describe, expect, it } from 'vitest';
import { collectNames, onceCalls, readSource } from '../../src/lib/scan.ts';

const names = collectNames([
	readSource('export const i18n = createI18n({});\nexport const { t } = i18n;', false)
]);
const IMPORT = "import { t, i18n } from '../i18n';";

const inModule = (code: string) => onceCalls(readSource(`${IMPORT}\n${code}`, false), names);
const inComponent = (script: string, markup = '', attributes = ' lang="ts"') =>
	onceCalls(readSource(`<script${attributes}>\n${IMPORT}\n${script}\n</script>\n${markup}`, true), names);

describe('t() calls that run once', () => {
	it('are found where a file loads', () => {
		for (const code of [
			"export const TABS = [{ value: 'all', label: t('a') }] as const;",
			"export const KINDS: Record<Kind, { label: string }> = { a: { label: t('a') } };",
			"export const LABELS = DAYS.map((days) => ({ label: t('a', { days }) }));",
			"export const LABELS = DAYS.map(d => { const n = d + 1; return t('a', { n }); });",
			"export const CANCEL = { text: t('a') } as const;",
			"export default { ...rest, title: t('a') };",
			"const s = z.string().min(1, t('a'));",
			"const s = `x ${t('a')}`;",
			"const x = ok ? t('a') : 'b';",
			"const x = i18n.t('a');",
			"const { t: tr } = i18n; const x = tr('a');",
			"const f = () => 1, x = t('a');",
			"const f = () => 1\nexport const x = t('a')",
			"const x = { f: () => 1, label: t('a') };"
		]) {
			expect(inModule(code).map((c) => c.scope), code).toEqual(['module']);
		}
		expect(inModule("const a = 1;\n\nconst b = t('a');")).toEqual([{ line: 4, scope: 'module' }]);
	});

	it('are not the ones in a function, a getter or a class', () => {
		for (const code of [
			"export const tabs = () => [{ label: t('a') }];",
			"const x = { get label() { return t('a') } };",
			"export function f(): string { return t('a'); }",
			"function f(): Promise<{ a: string }> { return t('a') }",
			"const f = (): { a: string } => ({ a: t('a') });",
			"export const load = async ({ parent }) => ({ title: t('a') });",
			"export const actions = { async default({ request }) { return fail(400, { m: t('a') }); } };",
			"const f = async () => {\n const x = 1\n const y = t('a')\n}",
			"const f = () => DAYS.map((d) => t('a', { d }));",
			"class A { label = t('a'); }",
			"const f = (x = t('a')) => x;",
			"function f(x = t('a')) {}",
			"export const x = $derived(t('a'));",
			"// t('a')",
			"const s = \"t('a')\";"
		]) {
			expect(inModule(code), code).toEqual([]);
		}
		// Another `t`: nothing says it translates.
		expect(onceCalls(readSource("const x = t('a');", false), names)).toEqual([]);
	});

	it('are found where a component is created', () => {
		for (const script of [
			"const label = t('a');",
			"const FIELDS = { name: { type: 'text', label: t('a') } };",
			"let { back = { label: t('a') } } = $props();",
			"let { label = t('a') }: Props = $props();",
			"let tabs = $state([{ label: t('a') }]);"
		]) {
			expect(inComponent(script).map((c) => c.scope), script).toEqual(['component']);
			expect(inComponent(script, '', ' module').map((c) => c.scope), script).toEqual(['module']);
		}
	});

	it('are not what Svelte runs again, nor a first value on purpose', () => {
		for (const script of [
			"const label = $derived(t('a'));",
			"const label = $derived<string[]>([t('a')]);",
			"const label = $derived.by(() => t('a'));",
			"$effect(() => { document.title = t('a'); });",
			"onMount(() => { toast(t('a')); });",
			"let name = $state(t('a'));",
			"const first = untrack(() => t('a'));"
		]) {
			expect(inComponent(script), script).toEqual([]);
		}
		expect(inComponent('', "{t('a')}{@const x = t('b')}<A label={t('a')} onclick={() => t('c')} />")).toEqual([]);
	});
});
