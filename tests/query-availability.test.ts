import { resolveQueryTemplate } from '../src/views/recipe-templates';
import { QUERY_EDIT_TIP } from '../src/views/recipe-picker-modal';
import { REFERENCE_SKILL_MD } from '../src/views/reference-base-files';
import { refreshNotice, migrationNotice } from '../src/views/regenerate-query-views';
import { embedFailureMessage } from '../src/views/insert-base-block';

const id = 'controls-by-family-list';

it('resolves only built-ins, never a custom definition with a matching ID', () => {
	expect(resolveQueryTemplate({ id, source: 'shipped' })).toMatchObject({ ok: true, template: expect.stringContaining('views:') });
	for (const recipeId of ['custom', 'evidence-junctions-by-control']) {
		expect(resolveQueryTemplate({ id: recipeId, title: 'My query', source: 'user' })).toEqual({
			ok: false, message: '“My query” is a custom recipe. The picker can apply only built-in queries.',
		});
	}
	expect(resolveQueryTemplate({ id, title: 'My query', source: 'user' })).toEqual({
		ok: false, message: '“My query” reuses a built-in ID. Use the built-in “Controls by family” in this list instead; a copy in your vault is not applied.',
	});
});

it('explains a validation problem before the custom query limitation', () => {
	expect(resolveQueryTemplate({ id, source: 'user', validationError: 'Missing the shape field.' }))
		.toEqual({ ok: false, message: 'Missing the shape field.' });
});

it('shows the coverage alternative in the refresh notice, not just an error count', () => {
	const reason = 'Audit gaps was withdrawn. Run Evidence: create coverage report.';
	expect(refreshNotice({ scanned: 2, skipped: 1, regenerated: 0, legacyDetected: 0, errors: [{ note: 'index.md', reason }] })).toContain(reason);
});

it.each(['refresh', 'migration'])('caps %s notices at five problems and avoids repeating paths', kind => {
	const errors = Array.from({ length: 7 }, (_, i) => ({ note: `Note${i}.md`, reason: `Could not read Note${i}.md.` }));
	const counts = { scanned: 7, skipped: 0, regenerated: 0, migrated: 0, legacyDetected: 0, errors };
	const notice = kind === 'refresh' ? refreshNotice(counts) : migrationNotice(counts);
	expect(notice.split('\n').slice(1)).toEqual([...errors.slice(0, 5).map(e => e.reason), 'and 2 more']);
	expect(errors).toHaveLength(7);
});

it('names the supported edit and how to keep independent view edits', () => {
	expect(QUERY_EDIT_TIP).toMatch(/options.*index\.md.*refresh.*view\.base.*copy/i);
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
