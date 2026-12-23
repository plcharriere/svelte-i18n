<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { RichPart } from './icu.ts';
	import { rich } from './t.svelte.ts';
	import type { TagSnippet } from './types.ts';

	let { key, params, ...tags }: { key: string; params?: Record<string, unknown>; [tag: string]: unknown } =
		$props();
	const parts = $derived(rich(key, params, tags));
</script>

<!-- No line breaks between the pieces: they would show as spaces in the sentence. -->
{#snippet nodes(list: RichPart[])}{#each list as part}{#if typeof part === 'string'}{part}{:else}{@render tag(part.name, part.children)}{/if}{/each}{/snippet}
{#snippet tag(name: string, children: RichPart[])}{#snippet content()}{@render nodes(children)}{/snippet}{#if typeof tags[name] === 'function'}{@render (tags[name] as TagSnippet)(content as Snippet)}{:else if name === 'b'}<b>{@render content()}</b>{:else if name === 'i'}<i>{@render content()}</i>{:else if name === 'strong'}<strong>{@render content()}</strong>{:else if name === 'em'}<em>{@render content()}</em>{:else if name === 'br'}<br />{:else}{@render content()}{/if}{/snippet}
{@render nodes(parts)}
