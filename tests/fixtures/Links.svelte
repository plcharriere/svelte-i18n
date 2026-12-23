<script lang="ts">
	import I18n from '../../src/lib/I18n.svelte';

	let late = $state(false);
	let href = $state('/about');

	export function reveal() {
		late = true;
	}
	export function setHref(value: string) {
		href = value;
	}
</script>

<I18n />
<a id="static" href="/cart">cart</a>
<a id="dynamic" {href}>dynamic</a>
<a id="switcher" href="/es/cart">es</a>
<a id="file" href="/brochure.pdf" download>file</a>
<form id="form" action="/search">
	<button id="button" formaction="/search?/save">save</button>
	<input id="submit" type="submit" formaction="/search?/draft" />
</form>
{#if late}
	<nav>
		<a id="late" href="/late?x=1#h">late</a>
		<svg><a id="svg" href="/svg">svg</a></svg>
	</nav>
{/if}
