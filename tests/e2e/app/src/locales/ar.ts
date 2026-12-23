import { schema, typed } from '@plcharriere/svelte-i18n';

export default schema({
	nav: { home: 'الرئيسية', about: 'حول' },
	home: { title: 'مرحبا', color: 'لون', date: typed<{ day: Date }>('{day, date, ::yMMMd}') },
	about: { title: 'من نحن' },
	links: { title: 'روابط' },
	form: { title: 'نموذج', done: 'أرسل' },
	goto: { title: 'اذهب' },
	load: { title: 'محمل' },
	rich: {
		cart: typed<{ count: number }>(
			'وافق على <terms>الشروط</terms> لشراء <b>{count, plural, one {# عنصر} other {# عناصر}}</b>.<br>شكرا <icon/>'
		)
	},
	error: { title: 'ليس هنا' },
	unused: { text: 'UNUSED-AR' }
});
