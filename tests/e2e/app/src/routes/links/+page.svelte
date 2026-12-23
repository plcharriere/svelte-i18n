<script lang="ts">
	import { resolve } from '$app/paths';
	import { localizeHref, t } from '../../i18n';

	let shown = $state(false);
	let to = $state<'/about' | '/form'>('/about');
	let own = $state(false);
</script>

<h1>{t('links.title')}</h1>
<button id="show" onclick={() => (shown = true)}>show</button>
<button id="change" onclick={() => (to = '/form')}>change</button>
<button id="own" onclick={() => (own = true)}>own</button>

<a id="static" href="/about">static</a>
<a id="dynamic" href={resolve(to)}>dynamic</a>
<a id="query" href="/about?a=1&amp;b=2#c">query</a>
<a id="arabic" href={own ? localizeHref('/about', 'ar') : '/about'}>one's own</a>
<a id="named" href={localizeHref('/about', 'ar')}>arabic</a>
<a id="file" href="/about" download>file</a>
<a id="external" href="/about" rel="external">external</a>
<a id="absolute" href="https://example.com/about">absolute</a>
<a id="hash" href="#show">hash</a>
<svg width="10" height="10"><a id="svg" href="/about" aria-label="svg"><rect width="10" height="10" /></a></svg>
{#if shown}
	<div><a id="late" href="/about">late</a></div>
	<form id="late-form" action="/form"><button id="late-button" formaction="/form?/other">x</button></form>
{/if}
