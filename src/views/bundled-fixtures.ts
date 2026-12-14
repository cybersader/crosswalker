import type { MappingForm } from '../generation/import-set';

// The plugin and tests use the same TSV files. The production text loader
// embeds their contents so the developer command needs no filesystem access.
export interface BundledFixture {
	id: string;
	displayName: string;
	subjectOntology: string;
	objectOntology: string;
	mappingForm: MappingForm;
	rowCount: number;
	tsv: string;
}

export const BUNDLED_FIXTURES: BundledFixture[] = [
	{
		id: 'moonwharf-to-glowbuoy',
		displayName: 'Moonwharf Rules → Glowbuoy Practices',
		subjectOntology: 'moonwharf',
		objectOntology: 'glowbuoy',
		mappingForm: 'notes',
		rowCount: 10,
		tsv: require('../../tools/fixtures/realistic/moonwharf-to-glowbuoy.sssom.tsv') as string,
	},
	{
		id: 'moonwharf-to-mothwake',
		displayName: 'Moonwharf Rules → Mothwake Checks',
		subjectOntology: 'moonwharf',
		objectOntology: 'mothwake',
		// Notes allow one claim per endpoint pair. A table keeps both bell claims.
		mappingForm: 'table',
		rowCount: 13,
		tsv: require('../../tools/fixtures/realistic/moonwharf-to-mothwake.sssom.tsv') as string,
	},
];
