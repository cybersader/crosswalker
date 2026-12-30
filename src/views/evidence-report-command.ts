/**
 * evidence-report-command.ts — run the evidence-coverage report and open it.
 *
 * The seam between the pure pieces (queries in `src/tier2/evidence-coverage.ts`,
 * rendering in `src/views/evidence-report.ts`) and Obsidian. Everything that
 * touches a vault or a database lives here so the other two stay unit-testable.
 *
 * The report is written to a note rather than shown in a modal because a
 * compliance reader needs to keep it, link to it, and put it in front of
 * somebody else. It is regenerated wholesale each run — see the disposability
 * note in `evidence-report.ts`.
 */

import { App, FuzzySuggestModal, Notice, TFile } from 'obsidian';
// S15: the one composition of a configured folder plus a file name.
import { joinInFolder } from './evidence-link';
import {
	allDocumentChecksFailed,
	checkEvidenceDocuments,
	evidenceForControl,
	diagnoseExcludedJunctions,
	evidenceCoverageByConcept,
	evidenceCoverageSummary,
	listSupersededSubjects,
	listControlsOutsideTotal,
	listUnbaselinedValidJunctions,
} from '../tier2/evidence-coverage';
import { evidenceClock } from '../tier2/evidence-dates';
import { vaultEvidenceResolver } from '../tier2/evidence-documents';
import { vaultJunctionObjectReader } from '../tier2/evidence-junction-reader';
import { readProjectionStatus, type ProjectionResult } from '../tier2/projector';
import { asTier2Db, type Tier2DbLike } from '../tier2/db';
import { readNoteFrontmatterState } from '../export/vault-reader';
import { isTier1Curie } from '../validation/validator';
import { coverageSources, sourceWarning } from './coverage-sources';
import { readIncompleteSourceCheck, importSetSourceColumnsPath } from '../import/import-set-recipes';
import { renderEvidenceReport } from './evidence-report';

/** One ontology the index knows about, as offered in the chooser. */
export interface OntologyChoice {
	id: string;
	name: string;
	conceptCount: number;
}

/**
 * Ontologies present in the index, with their concept counts.
 *
 * Counted from `concepts` rather than read from `ontologies.control_count`,
 * because that column is a stored total that can fall out of step with the rows
 * actually projected. A chooser showing a number that disagrees with the report
 * it produces is worse than one showing no number.
 */
export async function listOntologiesForReport(dbLike: Tier2DbLike): Promise<OntologyChoice[]> {
	const db = asTier2Db(dbLike);
	const rows = await db.exec({
		sql: `
			SELECT o.id, o.name, COUNT(c.curie) AS concept_count
			FROM ontologies o
			LEFT JOIN framework_entries c ON c.ontology_id = o.id
			GROUP BY o.id, o.name
			ORDER BY o.id
		`,
		rowMode: 'array',
		returnValue: 'resultRows',
	});

	return rows.map((r) => ({
		id: String(r[0]),
		name: String(r[1] ?? r[0]),
		conceptCount: Number(r[2] ?? 0),
	}));
}

/**
 * Vault path for one ontology's report. Stable, so re-runs replace in place.
 *
 * S15 (2026-09-04). Composed through the SAME `joinInFolder` the junction path
 * uses. This used to compose `${folder}/...` and normalize with the host, which
 * is a second composition rule for the same class of settings value: it and the
 * junction path agreed only because both callers happened to pre-normalize
 * through the accessors first.
 */
export function evidenceReportPath(folder: string, ontologyId: string): string {
	const safe = ontologyId.replace(/[\\/:*?"<>|]/g, '-');
	return joinInFolder(folder, `Evidence coverage - ${safe}.md`);
}

/** Chooser shown only when the vault holds more than one ontology. */
class OntologyPickerModal extends FuzzySuggestModal<OntologyChoice> {
	constructor(
		app: App,
		private readonly choices: OntologyChoice[],
		private readonly onChoose: (choice: OntologyChoice) => void,
	) {
		super(app);
		this.setPlaceholder('Choose a framework to report on');
	}

	getItems(): OntologyChoice[] {
		return this.choices;
	}

	getItemText(choice: OntologyChoice): string {
		const noun = choice.conceptCount === 1 ? 'control' : 'controls';
		return `${choice.name} (${choice.conceptCount} ${noun})`;
	}

	onChooseItem(choice: OntologyChoice): void {
		this.onChoose(choice);
	}
}

type ReportRefresh = Pick<ProjectionResult, 'success' | 'aborted' | 'notIndexed' | 'notIndexedPath' | 'unreadableLinks' | 'coverageStamp'>
	& { errors?: Omit<ProjectionResult['errors'][number], 'message'>[] };

/** Everything the runner needs from the plugin, narrowed for testability. */
export interface EvidenceReportDeps {
	app: App;
	openTier2: () => Promise<{ db: Tier2DbLike }>;
	/**
	 * Refresh canonical notes into the report data before reading it. Explicit
	 * report actions do this even when background refresh-on-load is disabled.
	 */
	refreshForReport?: () => Promise<ReportRefresh>;
	reportFolder: string;
	/** Injected so tests are deterministic. */
	now?: () => Date;
}

const REFRESH_FAILED = 'Could not refresh the coverage data. Wait for indexing to finish, then try again. If this continues, reset the search data and retry.';

function refreshFailure(result: ReportRefresh): string {
	const lead = 'Could not refresh the coverage data.';
	if (result.notIndexed) {
		return `${lead} Indexing is not finished${result.notIndexedPath ? ` for ${result.notIndexedPath}` : ''}. Wait for indexing to finish and run the report again.`;
	}
	if (result.aborted) return `${lead} The refresh was interrupted. Run the report again.`;
	const error = result.errors?.[0];
	const path = error && !error.vault_path.startsWith('<') ? error.vault_path : '';
	switch (error?.kind) {
		case 'properties': return `${lead} Check ${path} for missing or unreadable properties and run the report again.`;
		case 'mapping-table': return `${lead} Could not read the mapping table${path ? ` at ${path}` : ''}. Check the file and run the report again.`;
		case 'conversion-marker': return `${lead} Could not read the conversion record at ${path}. Resolve the unfinished conversion and run the report again.`;
		default: return `${lead}${path ? ` The refresh stopped at ${path}.` : ''} The cause is unknown. Wait for indexing to finish and run the report again.`;
	}
}

/** Never use old rows after a failed, interrupted or incomplete pass. */
async function refreshCoverage(deps: Pick<EvidenceReportDeps, 'refreshForReport'>): Promise<ReportRefresh | undefined> {
	if (!deps.refreshForReport) return undefined;
	let result: ReportRefresh;
	try {
		result = await deps.refreshForReport();
	} catch {
		throw new Error(refreshFailure({ success: false }));
	}
	if (!result.success || result.aborted || result.notIndexed || result.errors?.length) {
		throw new Error(refreshFailure(result));
	}
	return result;
}

async function checkedStatus(db: Tier2DbLike, refresh?: ReportRefresh) {
	const status = await readProjectionStatus(db);
	if (status.mode === 'partial' || status.succeeded === false
		|| (refresh?.coverageStamp && (status.lastProjectedAt !== refresh.coverageStamp || status.mode !== 'full' || !status.succeeded))) {
		throw new Error(REFRESH_FAILED);
	}
	return status;
}

export type EvidenceViewDeps = Required<Pick<EvidenceReportDeps, 'app' | 'openTier2' | 'refreshForReport'>>;

/** The same complete, stamped pass as the report. Never use the last good
 * result after a failed refresh, even to populate the control chooser. */
async function withFreshCoverage<T>(deps: EvidenceViewDeps, read: (db: Tier2DbLike, result?: ReportRefresh) => Promise<T>) {
	let refresh: ReportRefresh | undefined;
	try {
		refresh = await refreshCoverage(deps);
	} catch (error) {
		// refreshCoverage emits only the curated, actionable report messages.
		return { message: (error instanceof Error ? error.message : REFRESH_FAILED).replace(/run the report again/i, 'reopen the query') };
	}
	try {
		const { db } = await deps.openTier2();
		const answer = await read(db, refresh);
		await checkedStatus(db, refresh);
		return answer;
	} catch {
		return { message: REFRESH_FAILED };
	}
}

export function listEvidenceControls(deps: EvidenceViewDeps) {
	return withFreshCoverage(deps, async db => {
		const rows = await asTier2Db(db).exec({
			sql: `SELECT c.curie, c.title, coalesce(nullif(o.name, ''), c.ontology_id)
				FROM framework_entries c LEFT JOIN ontologies o ON o.id = c.ontology_id ORDER BY c.curie`, rowMode: 'array', returnValue: 'resultRows',
		});
		return { controls: rows.filter(row => isTier1Curie(row[0])).map(row => ({ id: String(row[0]), title: String(row[1]), framework: String(row[2]) })) };
	});
}

export function readControlEvidence(deps: EvidenceViewDeps, control: string, at?: Date) {
	return withFreshCoverage(deps, async (db, refresh) => {
		const answer = await evidenceForControl(db, control, vaultEvidenceResolver(deps.app), vaultJunctionObjectReader(deps.app), at && evidenceClock(at));
		if (!answer) {
			const [note] = await asTier2Db(db).exec({ sql: 'SELECT is_group, is_removed FROM concepts WHERE curie = $control', bind: { $control: control }, rowMode: 'array', returnValue: 'resultRows' });
			if (note && !note[0]) return { message: `${control} is ${note[1] ? 'no longer in its source' : 'marked as withdrawn by its publisher'}, so it has no coverage. Its note and evidence links are still in the vault, and the coverage report lists them.` };
			if (note) return { message: `${control} is a note Crosswalker made to group controls, so it has no coverage of its own. Choose a control.` };
			const excluded = await diagnoseExcludedJunctions(db, undefined, control);
			const [replacement] = await listSupersededSubjects(db, excluded);
			const successors = replacement?.successors.map(item => item.curie).join(', ');
			const action = successors ? `Choose a replacement: ${successors}.` : 'Choose another control or import the framework again.';
			return { message: `${control} is no longer in the vault. ${action}` };
		}
		// Only the report checks the whole vault and can refuse a blanket lookup failure.
		const damaged = (refresh?.unreadableLinks ?? []).filter(link => !link.subject_curie || link.subject_curie === control);
		const set = answer.summary.import_set_id;
		const check = set && await readIncompleteSourceCheck(deps.app.vault.adapter, set);
		return {
			...answer, damaged: damaged.map(link => link.vault_path),
			...(set ? { sourcePath: importSetSourceColumnsPath(set) } : {}),
			...(check ? { sourceWarning: sourceWarning(check) } : {}),
		};
	});
}

/**
 * Build the report for one ontology and write it. Returns the note path.
 *
 * Creates the containing folder when absent: a command that fails because a
 * conventional folder does not exist yet is a command nobody runs twice.
 */
export async function writeEvidenceReport(
	deps: EvidenceReportDeps,
	ontologyId: string,
): Promise<string> {
	return writeRefreshedReport(deps, ontologyId, await refreshCoverage(deps));
}

async function writeRefreshedReport(deps: EvidenceReportDeps, ontologyId: string, refresh?: ReportRefresh): Promise<string> {
	const { db } = await deps.openTier2();
	// Taken once: every date below is judged at the moment the note says it was made.
	const generated = (deps.now ?? (() => new Date()))();

	// Diagnosed once and passed to both readers. The superseded section is
	// derived from these exact rows rather than from a query of its own, so its
	// counts cannot describe a different population than the exclusions table
	// printed a few lines below it.
	//
	// The evidence end of every link is checked against the vault first, and the
	// same answer is handed to every query, so a link whose document is missing
	// or unconfirmed is out of the percentages AND listed with its reason.
	const documents = await checkEvidenceDocuments(
		db,
		vaultEvidenceResolver(deps.app),
		vaultJunctionObjectReader(deps.app),
		ontologyId,
		undefined,
		evidenceClock(generated),
	);
	// A check that could confirm nothing would print every control as a gap.
	// That reads as a real compliance finding, so it is refused before anything
	// is written, and the previous report stays as it was.
	if (allDocumentChecksFailed(documents)) {
		throw new Error(
			'Crosswalker could not confirm that any evidence document exists, so nothing was written and the previous report was kept. '
			+ 'Wait for the vault to finish loading, then run the report again.',
		);
	}
	const excluded = await diagnoseExcludedJunctions(db, documents);

	const data = {
		ontologyId,
		summary: await evidenceCoverageSummary(db, ontologyId, documents),
		rows: await evidenceCoverageByConcept(db, ontologyId, documents),
		excluded,
		outsideTotal: await listControlsOutsideTotal(db, ontologyId),
		outsideFramework: documents.outsideFramework,
		unbaselined: await listUnbaselinedValidJunctions(db, documents, ontologyId),
		superseded: await listSupersededSubjects(db, excluded),
		outsideVault: documents.outsideVault,
		unreadableLinks: refresh?.unreadableLinks,
	};
	const sources = await coverageSources(deps.app, ontologyId, data.rows, data.outsideTotal);
	const status = await checkedStatus(db, refresh);
	const markdown = renderEvidenceReport({
		...data,
		sources,
		status,
		generatedAt: generated.toISOString(),
	});

	const path = evidenceReportPath(deps.reportFolder, ontologyId);
	// S11 (2026-09-04). The separator is LOCATED before it is sliced at: the vault
	// root is now a folder a person can choose, so this path can be
	// `Evidence coverage - x.md` with no separator, and `slice(0, -1)` on that
	// yields a truthy truncated file name that would be created as a folder.
	const sep = path.lastIndexOf('/');
	const folder = sep === -1 ? '' : path.slice(0, sep);
	if (folder && !deps.app.vault.getAbstractFileByPath(folder)) {
		await deps.app.vault.createFolder(folder);
	}

	const existing = deps.app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) {
		// AM-17 sweep (2026-08-31). The report is regenerated wholesale, so this
		// `modify` replaces the file's entire contents. `reportFolder` is a user
		// setting and the filename is derived from an ontology id, so a note of the
		// user's own can legitimately sit here - and it was being destroyed with no
		// warning, the same failure the evidence-link window carried.
		//
		// A report has no curie, so the identity it is checked against is the marker
		// it stamps on itself. Only a note that says it is a generated report may be
		// overwritten by one.
		//
		// AM-26 (2026-08-31). Read in THREE states, not two. The two-state read
		// answered null both for a stranger's plain note and for a report of ours
		// whose YAML a user had damaged, and the caller then told the second one "a
		// note that Crosswalker did not generate sits here. Move or rename that
		// note." - AM-19's exact false cause plus its banned instruction, at a site
		// added by the same pass that wrote AM-19. Absence of a fact is never a fact.
		const read = await readNoteFrontmatterState(deps.app, existing);
		if (read.state === 'unreadable') {
			throw new Error(
				`Crosswalker could not read the properties of ${path}, so it could not tell whether that note is a report it generated. `
				+ "Nothing was written. Fix that note's properties block, then run the report again.",
			);
		}
		if (read.state !== 'ok' || read.frontmatter.crosswalker_generated !== true) {
			throw new Error(
				`a note that Crosswalker did not generate already sits at ${path}. `
				+ 'Nothing was written. Move or rename that note, or change the report folder in settings.',
			);
		}
		await deps.app.vault.modify(existing, markdown);
	} else {
		await deps.app.vault.create(path, markdown);
	}
	return path;
}

/**
 * Command entry point: choose an ontology if needed, generate, open.
 *
 * Every failure surfaces as a Notice naming what to do next. The report is the
 * one surface where a silent no-op is most costly, because "no report appeared"
 * and "you have no gaps" are easy to confuse.
 */
export async function runEvidenceReportCommand(deps: EvidenceReportDeps): Promise<void> {
	let refresh: ReportRefresh | undefined;
	try {
		refresh = await refreshCoverage(deps);
	} catch (error) {
		new Notice(error instanceof Error ? error.message : REFRESH_FAILED);
		return;
	}

	let db: Tier2DbLike;
	try {
		({ db } = await deps.openTier2());
	} catch (err) {
		new Notice('Could not open the search index. Reload Obsidian, or run the reset search data command from the command palette, then try again.');
		return;
	}

	let choices: OntologyChoice[];
	try {
		choices = await listOntologiesForReport(db);
	} catch (err) {
		new Notice('Could not open the search index. Reload Obsidian, or run the reset search data command from the command palette, then try again.');
		return;
	}
	if (choices.length === 0) {
		new Notice('No imported frameworks found. Import structured data first, then run this report.');
		return;
	}

	const generate = async (choice: OntologyChoice): Promise<void> => {
		try {
			// A save while the chooser was open may have replaced the index. Only
			// refresh again if necessary, and still verify the final stamp before writing.
			if (choices.length > 1 && refresh?.coverageStamp) {
				const status = await readProjectionStatus(db);
				if (status.lastProjectedAt !== refresh.coverageStamp || status.mode !== 'full' || !status.succeeded) {
					refresh = await refreshCoverage(deps);
				}
			}
			const path = await writeRefreshedReport(deps, choice.id, refresh);
			const file = deps.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) await deps.app.workspace.getLeaf(true).openFile(file);
			new Notice(`Evidence coverage report written to ${path}`);
		} catch (err) {
			new Notice(`Could not write the report: ${err instanceof Error ? err.message : String(err)}`);
		}
	};

	if (choices.length === 1) {
		await generate(choices[0]);
		return;
	}
	new OntologyPickerModal(deps.app, choices, (choice) => { void generate(choice); }).open();
}
