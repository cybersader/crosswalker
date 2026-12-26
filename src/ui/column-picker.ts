/** A searchable list of source columns. Some lists have hundreds of them. */
import { App, FuzzySuggestModal } from 'obsidian';

export class ColumnPicker extends FuzzySuggestModal<string> {
	constructor(app: App, private readonly columns: readonly string[], placeholder: string, private readonly onChoose: (column: string) => void) {
		super(app);
		this.setPlaceholder(placeholder);
	}

	getItems(): string[] {
		return [...this.columns];
	}

	getItemText(column: string): string {
		return column;
	}

	onChooseItem(column: string): void {
		this.onChoose(column);
	}
}
