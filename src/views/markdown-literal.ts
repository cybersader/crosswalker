/** Prevent table breaks, raw HTML, tags, embeds and links in untrusted labels. */
export function literal(value: string): string {
	return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/[&<>|[\]`*_~#\\$^=%@]|:(?=\/\/)/g, c => `&#${c.charCodeAt(0)};`)
		.replace(/\b(www)\./gi, '$1&#46;');
}
