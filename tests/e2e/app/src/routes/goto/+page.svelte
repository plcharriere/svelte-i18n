<script lang="ts">
	import { goto as kitGoto, pushState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { goto, t } from '../../i18n';
</script>

<h1>{t('goto.title')}</h1>
<button id="ours" onclick={() => goto(resolve('/about') + '?a=1', { replace: true })}>ours</button>
<button id="kit" onclick={() => kitGoto(resolve('/about') + '?a=1')}>kit</button>
<button id="shallow" onclick={() => pushState('?photo=1', { photo: 1 })}>shallow</button>
<button id="shallow-path" onclick={() => kitGoto(resolve('/about'), { shallow: true, state: { photo: 1 } })}>shallow path</button>
<output id="photo">{(page.state as { photo?: number }).photo}</output>
