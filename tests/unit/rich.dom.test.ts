import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { normalizeConfig, setCurrentConfig } from '../../src/lib/config.ts';
import { clearDictionaryCache, primeDictionary } from '../../src/lib/dictionary.ts';
import RichCounter from '../fixtures/RichCounter.svelte';

let app: ReturnType<typeof mount>;
const shown = () => document.querySelector('p')!.innerHTML.replace(/<!--.*?-->/g, '');
const click = (id: string) => {
	document.getElementById(id)!.click();
	flushSync();
};

beforeEach(() => {
	clearDictionaryCache();
	setCurrentConfig(normalizeConfig({ locales: { en: { load: async () => ({}) } } }));
	primeDictionary('en', {
		items: '<b>{count, plural, one {# item} other {# items}}</b> in <cart>your cart</cart>',
		other: 'Nothing <i>here</i>, <valueOf>none</valueOf>'
	});
	app = mount(RichCounter, { target: document.body });
	flushSync();
});
afterEach(() => unmount(app));

it('updates in place when a param changes: a focused link stays focused', () => {
	expect(shown()).toBe('<b>1 item</b> in <a href="/cart">your cart</a>');
	const [bold, link] = [document.querySelector('b'), document.querySelector('a')!];
	link.focus();
	click('more');
	expect(shown()).toBe('<b>2 items</b> in <a href="/cart">your cart</a>');
	expect(document.querySelector('b')).toBe(bold);
	expect(document.activeElement).toBe(link);
});

it('follows its key', () => {
	click('other');
	expect(shown()).toBe('Nothing <i>here</i>, none');
});
