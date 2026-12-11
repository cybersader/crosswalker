import { StackFileError, type NoteStep, type StackFields } from './stack-file-contract';

export type FieldsYaml = (fields: StackFields) => string;

export function stackNoteText(step: NoteStep, fieldsYaml: FieldsYaml): string {
	return `---\n${fieldsYaml(step.frontmatter)}---\n\n${step.body}\n`;
}

export function setStackFields(target: string, text: string | undefined, fields: StackFields, fieldsYaml: FieldsYaml): string {
	if (text === undefined) throw new StackFileError(`Could not set fields on "${target}": the note is missing. Check the path and that an earlier step creates the note.`);
	if (!/^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/.test(text)) {
		throw new StackFileError(`Could not set fields on "${target}": it has no frontmatter. Add frontmatter or correct the path, then run the build again.`);
	}
	return text.replace(/^---\r?\n/, () => `---\n${fieldsYaml(fields)}`);
}
