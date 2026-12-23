<script lang="ts">
	import { T } from '../../i18n';

	let count = $state(1);
</script>

<button id="more" onclick={() => count++}>more</button>
<p id="rich">
	<T key="rich.cart" params={{ count }}>
		{#snippet terms(content)}<a href="/about">{@render content()}</a>{/snippet}
		{#snippet icon()}<svg width="1" height="1"></svg>{/snippet}
	</T>
</p>
