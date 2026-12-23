import { schema, typed } from '@plcharriere/svelte-i18n';

export default schema({
	nav: { home: 'Home', about: 'About' },
	home: { title: 'Welcome', color: 'Color', date: typed<{ day: Date }>('{day, date, ::yMMMd}') },
	about: { title: 'About us' },
	links: { title: 'Links' },
	form: { title: 'Form', done: 'Sent' },
	goto: { title: 'Goto' },
	load: { title: 'Loaded' },
	rich: {
		cart: typed<{ count: number }>(
			'Accept the <terms>terms</terms> to buy <b>{count, plural, one {# item} other {# items}}</b>.<br>Thanks <icon/>'
		)
	},
	error: { title: 'Not here' },
	unused: { text: 'UNUSED-EN' }
});
