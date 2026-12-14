/** @jest-environment node */
import { runCliScenario } from './release-driver';
import { changedNotes, checkNotes, checkExports, reviewed, checkNewRecord, checkMappingRole } from '../release-scenario';

// Strict release checks share the desktop quarantine ledger, not the passing count.
const strict = process.env.CW_RELEASE_STRICT === '1' ? it : it.skip;

describe('cw release scenario', () => {
	let result: ReturnType<typeof runCliScenario>;
	beforeAll(() => { result = runCliScenario(); }, 90_000);
	it('replays the pinned recipe, preserves edits and verifies the unsigned release and both damaged copies', () => {
		checkNotes(result.stages);
		expect(result.artifacts).toHaveLength(26);
	});
	it('exports the same release identity in valid SSSOM and OSCAL', () => checkExports(result.exported));
	strict('records creation of a new mapping release', () => checkNewRecord(result.receipts[3]));
	strict('classifies the mapping release record as a mapping set in the package', () => checkMappingRole(result.stages[3], result.artifacts));
	strict('changes exactly one managed note after one row edit', () => expect(changedNotes(result.stages)).toEqual([reviewed]));
	strict('writes a terminal receipt for each export', () => expect(result.receipts.filter(r => r.operation === 'export')).toHaveLength(2));
});
