// cw import has no mapping-form switch. Use its filesystem adapter and the
// plugin's real table importer, without pretending this is a public CLI flag.
import { readFileSync } from 'node:fs';
import { installDeterminism } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { importSssom } from '../../src/import/sssom-importer';

const [vault, source, set] = process.argv.slice(2);
installDeterminism();
const result = await importSssom(createFsApp(vault) as never, readFileSync(source, 'utf8'), null, null, {
	outputFolder: 'Maps', mappingForm: 'table', importSet: set ? { id: set } : 'new',
	overwriteMode: 'replace', runTier2Projection: false,
});
if (!result.generation?.success || result.unresolved.length || result.rowsWritten !== 10_000) {
	throw new Error(JSON.stringify([result.generation?.errors, result.summary, result.rowsWritten]));
}
console.log(`Set id: ${result.generation.importSetId}.`);
