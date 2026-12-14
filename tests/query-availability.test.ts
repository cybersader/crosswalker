import { resolveQueryTemplate } from '../src/views/recipe-templates';
import { QUERY_EDIT_TIP } from '../src/views/recipe-picker-modal';
import { REFERENCE_SKILL_MD } from '../src/views/reference-base-files';
import { refreshNotice } from '../src/views/regenerate-query-views';
import { embedFailureMessage } from '../src/views/insert-base-block';

const id = 'controls-by-family-list';

it('resolves only built-ins, never a custom definition with a matching ID', () => {
	expect(resolveQueryTemplate({ id, source: 'shipped' })).toMatchObject({ ok: true, template: expect.stringContaining('views:') });
	for (const recipeId of ['custom', id, 'evidence-junctions-by-control']) {
		expect(resolveQueryTemplate({ id: recipeId, source: 'user' })).toMatchObject({ ok: false, message: expect.stringMatching(/custom.*built-in/i) });
	}
});

it('explains a validation problem before the custom query limitation', () => {
	expect(resolveQueryTemplate({ id, source: 'user', validationError: 'Missing the shape field.' }))
		.toEqual({ ok: false, message: 'Missing the shape field.' });
});

it('shows the coverage alternative in the refresh notice, not just an error count', () => {
	const reason = 'Audit gaps was withdrawn. Run Evidence: create coverage report.';
	expect(refreshNotice({ scanned: 2, skipped: 1, regenerated: 0, legacyDetected: 0, errors: [{ note: 'index.md', reason }] })).toContain(reason);
});

it('names the supported edit and how to keep independent view edits', () => {
	expect(QUERY_EDIT_TIP).toMatch(/params.*index\.md.*refresh.*view\.base.*copy/i);
	expect(QUERY_EDIT_TIP).not.toContain('_crosswalker/views/');
	expect(REFERENCE_SKILL_MD).toMatch(/custom query recipes.*built-in/i);
});

it('gives both embed commands the same actionable recovery instead of an internal token', () => {
	for (const reason of ['no-editor', 'unknown-error'] as const) {
		const message = embedFailureMessage('my-query', reason);
		expect(message).toMatch(/my-query.*markdown.*try again/i);
		expect(message).not.toContain(reason);
	}
});
