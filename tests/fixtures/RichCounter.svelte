<script lang="ts">
	import type { Snippet } from 'svelte';
	import T from '../../src/lib/RichText.svelte';

	let count = $state(1);
	let key = $state('items');
</script>

<button id="more" onclick={() => count++}>+</button>
<button id="other" onclick={() => (key = 'other')}>other</button>
<p><T {key} params={{ count }}>{#snippet cart(content: Snippet)}<a href="/cart">{@render content()}</a>{/snippet}</T></p>
