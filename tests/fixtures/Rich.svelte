<script lang="ts">
	import type { Snippet } from 'svelte';
	import T from '../../src/lib/RichText.svelte';

	let { k, params, snippets = true }: { k: string; params?: Record<string, unknown>; snippets?: boolean } = $props();
</script>

<p>
	{#if snippets}<T key={k} {params}>{#snippet terms(content: Snippet)}<a href="/terms">{@render content()}</a>{/snippet}{#snippet icon()}<svg></svg>{/snippet}</T
		>{:else}<T key={k} {params} />{/if}
</p>
