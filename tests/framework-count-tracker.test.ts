/**
 * framework-count-tracker.test.ts — verifies incremental status-bar framework
 * counting against full-vault `discoverFrameworksFromCache`, covering every
 * trap plus a seeded randomized sequence of hundreds of operations.
 */

import {
	discoverFrameworksFromCache,
	FrameworkCountTracker,
	type DiscoveryCacheEntry,
	type FrameworkCountFileRef,
	type FrameworkCountStatus,
	type FrameworkCountVaultAccess,
} from '../src/discovery/installed-frameworks';

function fileRef(path: string): FrameworkCountFileRef {
	return { path, name: path.slice(path.lastIndexOf('/') + 1) };
}

function conceptCache(
	curie: string,
	extra: Record<string, unknown> = {},
	producerKind = 'plugin-engine',
): DiscoveryCacheEntry {
	return {
		frontmatter: {
			curie,
			kind: 'concept',
			_crosswalker: {
				producer: { kind: producerKind },
				...(extra._crosswalker && typeof extra._crosswalker === 'object' ? extra._crosswalker : {}),
			},
			...extra,
		},
	};
}

function ordinaryCache(title = 'Ordinary note'): DiscoveryCacheEntry {
	return { frontmatter: { title } };
}

/**
 * In-memory vault + metadataCache simulator supporting delayed indexing
 * (null cache entries), file/folder renames and deletes, and call counting
 * so tests can assert that incremental edits do not trigger whole-vault scans.
 */
class SimulatedVault {
	readonly files = new Map<string, DiscoveryCacheEntry | null>();
	fullScanCalls = 0;
	getByPathCalls = 0;
	getCacheCalls = 0;

	readonly access: FrameworkCountVaultAccess = {
		getMarkdownFiles: () => {
			this.fullScanCalls += 1;
			const out: FrameworkCountFileRef[] = [];
			for (const path of this.files.keys()) {
				if (path.toLowerCase().endsWith('.md')) out.push(fileRef(path));
			}
			return out;
		},
		getMarkdownFileByPath: (path: string) => {
			this.getByPathCalls += 1;
			if (!path.toLowerCase().endsWith('.md') || !this.files.has(path)) return null;
			return fileRef(path);
		},
		getFileCache: (file: FrameworkCountFileRef) => {
			this.getCacheCalls += 1;
			return this.files.get(file.path) ?? null;
		},
	};

	fullScanExpected(): FrameworkCountStatus {
		const mdFiles: FrameworkCountFileRef[] = [];
		for (const path of this.files.keys()) {
			if (path.toLowerCase().endsWith('.md')) mdFiles.push(fileRef(path));
		}
		const full = discoverFrameworksFromCache(mdFiles, (f) => this.files.get(f.path) ?? null);
		return full.state === 'indexing'
			? { state: 'indexing', pending: full.pending }
			: { state: 'ready', count: full.frameworks.length };
	}

	resetCounters(): void {
		this.fullScanCalls = 0;
		this.getByPathCalls = 0;
		this.getCacheCalls = 0;
	}
}

/** Deterministic PRNG (Mulberry32) so randomized tests are reproducible. */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe('FrameworkCountTracker', () => {
	it('does not rescan the vault on ordinary-note edits or same-framework edits', () => {
		const vault = new SimulatedVault();
		vault.files.set('Notes/a.md', ordinaryCache('A'));
		vault.files.set('Notes/b.md', { frontmatter: undefined });
		vault.files.set('Frameworks/alpha/c1.md', conceptCache('alpha:1'));
		vault.files.set('Frameworks/beta/c1.md', conceptCache('beta:1'));

		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });
		expect(vault.fullScanCalls).toBe(1);

		vault.resetCounters();
		// Ordinary note autosave: changed + resolved
		vault.files.set('Notes/a.md', ordinaryCache('A edited'));
		expect(tracker.notePathChanged('Notes/a.md')).toBe(true);
		expect(tracker.noteResolved()).toBe(false);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });
		expect(vault.fullScanCalls).toBe(0);
		expect(vault.getByPathCalls).toBe(1);
		expect(vault.getCacheCalls).toBe(1);

		vault.resetCounters();
		// Crosswalker note body edit (same framework): changed + resolved
		vault.files.set('Frameworks/alpha/c1.md', conceptCache('alpha:1', { title: 'Updated' }));
		expect(tracker.notePathChanged('Frameworks/alpha/c1.md')).toBe(true);
		expect(tracker.noteResolved()).toBe(false);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });
		expect(vault.fullScanCalls).toBe(0);
		expect(vault.getByPathCalls).toBe(1);
		expect(vault.getCacheCalls).toBe(1);
	});

	it('treats null cache as indexing (never ordinary) at start and on new notes', () => {
		const vault = new SimulatedVault();
		vault.files.set('Frameworks/alpha/c1.md', conceptCache('alpha:1'));
		vault.files.set('Notes/pending.md', null);

		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual({ state: 'indexing', pending: 1 });
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());

		// Pending note finishes indexing -> resolved clears indexing state without full scan
		vault.resetCounters();
		vault.files.set('Notes/pending.md', ordinaryCache());
		expect(tracker.noteResolved()).toBe(true);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });
		expect(vault.fullScanCalls).toBe(0);

		// New note created before Obsidian indexes it
		vault.resetCounters();
		vault.files.set('Frameworks/gamma/g1.md', null);
		expect(tracker.notePathCreated('Frameworks/gamma/g1.md', false)).toBe(true);
		expect(tracker.flush(vault.access)).toEqual({ state: 'indexing', pending: 1 });
		expect(vault.fullScanCalls).toBe(0);

		// Note gets indexed via changed event
		vault.files.set('Frameworks/gamma/g1.md', conceptCache('gamma:1'));
		expect(tracker.notePathChanged('Frameworks/gamma/g1.md')).toBe(true);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });
		expect(vault.fullScanCalls).toBe(0);

		// A framework literally named "indexing" does not collide with the unindexed sentinel
		vault.files.set('Frameworks/indexing/i1.md', conceptCache('indexing:1'));
		tracker.notePathCreated('Frameworks/indexing/i1.md', false);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 3 });
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
	});

	it('handles gaining, losing, changing framework or set, and deleting the last note', () => {
		const vault = new SimulatedVault();
		vault.files.set('Notes/x.md', ordinaryCache());
		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 0 });

		// Ordinary note gains Crosswalker metadata
		vault.files.set('Notes/x.md', conceptCache('alpha:1', { _crosswalker: { producer: { kind: 'cli' }, import_set: { id: 's1' } } }));
		tracker.notePathChanged('Notes/x.md');
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });

		// Same framework, different import set -> still 1
		vault.files.set('Notes/x.md', conceptCache('alpha:1', { _crosswalker: { producer: { kind: 'cli' }, import_set: { id: 's2' } } }));
		tracker.notePathChanged('Notes/x.md');
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });

		// Changes framework alpha -> beta -> still 1
		vault.files.set('Notes/x.md', conceptCache('beta:1'));
		tracker.notePathChanged('Notes/x.md');
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });

		// Second note in alpha -> 2
		vault.files.set('Frameworks/a.md', conceptCache('alpha:2'));
		tracker.notePathCreated('Frameworks/a.md', false);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });

		// Becomes a crosswalk-edge (loses framework membership) -> 1
		vault.files.set('Notes/x.md', {
			frontmatter: {
				kind: 'crosswalk-edge',
				subject_id: 'beta:1',
				object_id: 'gamma:1',
				_crosswalker: { producer: { kind: 'cli' } },
			},
		});
		tracker.notePathChanged('Notes/x.md');
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });

		// Delete the last note of alpha -> 0
		vault.files.delete('Frameworks/a.md');
		tracker.notePathDeleted('Frameworks/a.md', false);
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 0 });
	});

	it('counts removed controls and generated group notes identically to full discovery', () => {
		const vault = new SimulatedVault();
		vault.files.set('Frameworks/r/removed.md', {
			frontmatter: {
				curie: 'rem:1',
				kind: 'concept',
				_crosswalker: {
					producer: { kind: 'plugin-engine' },
					removed_from_source: { removed_at: '2026-12-26T00:00:00.000Z' },
				},
			},
		});
		vault.files.set('Frameworks/g/group.md', {
			frontmatter: {
				curie: 'grp:fam-1',
				kind: 'concept',
				_crosswalker: {
					producer: { kind: 'plugin-engine' },
					generated_group: true,
				},
			},
		});
		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });
	});

	it('handles folder renames (including underscore prefix toggles) and folder deletes', () => {
		const vault = new SimulatedVault();
		vault.files.set('Frameworks/alpha/a1.md', conceptCache('alpha:1'));
		vault.files.set('Frameworks/beta/b1.md', conceptCache('beta:1'));

		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });

		// Rename Frameworks/alpha -> _hidden/alpha (single folder event, no per-file events)
		const moved = vault.files.get('Frameworks/alpha/a1.md')!;
		vault.files.delete('Frameworks/alpha/a1.md');
		vault.files.set('_hidden/alpha/a1.md', moved);
		tracker.notePathRenamed('_hidden/alpha', 'Frameworks/alpha', true);
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });

		// Rename _hidden/alpha -> Visible/alpha
		vault.files.delete('_hidden/alpha/a1.md');
		vault.files.set('Visible/alpha/a1.md', moved);
		tracker.notePathRenamed('Visible/alpha', '_hidden/alpha', true);
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });

		// Delete folder Frameworks/beta (single folder delete event)
		vault.files.delete('Frameworks/beta/b1.md');
		tracker.notePathDeleted('Frameworks/beta', true);
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });
	});

	it('handles bulk imports of hundreds of notes with staggered cache readiness', () => {
		const vault = new SimulatedVault();
		vault.files.set('Notes/existing.md', ordinaryCache());
		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 0 });

		// Bulk write 300 notes across 3 frameworks, initially unindexed
		const frameworks = ['fw-a', 'fw-b', 'fw-c'];
		const created: string[] = [];
		for (let i = 0; i < 300; i++) {
			const fw = frameworks[i % 3];
			const p = `Frameworks/${fw}/n-${i}.md`;
			vault.files.set(p, null);
			tracker.notePathCreated(p, false);
			created.push(p);
		}
		expect(tracker.flush(vault.access)).toEqual({ state: 'indexing', pending: 300 });

		// First half gets indexed via changed events
		for (let i = 0; i < 150; i++) {
			const fw = frameworks[i % 3];
			vault.files.set(created[i], conceptCache(`${fw}:${i}`));
			tracker.notePathChanged(created[i]);
		}
		expect(tracker.flush(vault.access)).toEqual({ state: 'indexing', pending: 150 });
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());

		// Second half becomes ready and resolved fires
		for (let i = 150; i < 300; i++) {
			const fw = frameworks[i % 3];
			vault.files.set(created[i], conceptCache(`${fw}:${i}`));
		}
		tracker.noteResolved();
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 3 });
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
	});

	it('reconciles rename + recreate at the old path inside one debounce window', () => {
		const vault = new SimulatedVault();
		vault.files.set('Frameworks/a.md', conceptCache('alpha:1'));
		const tracker = new FrameworkCountTracker();
		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 1 });

		vault.resetCounters();
		// Move a.md -> b.md, then create a brand-new beta note at a.md before flush.
		vault.files.set('Frameworks/b.md', vault.files.get('Frameworks/a.md')!);
		vault.files.delete('Frameworks/a.md');
		tracker.notePathRenamed('Frameworks/b.md', 'Frameworks/a.md', false);
		vault.files.set('Frameworks/a.md', conceptCache('beta:1'));
		tracker.notePathCreated('Frameworks/a.md', false);

		expect(tracker.flush(vault.access)).toEqual({ state: 'ready', count: 2 });
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
		expect(vault.fullScanCalls).toBe(0);
	});

	it('matches full-vault discovery after every step of 500 randomized vault operations', () => {
		const rand = mulberry32(303_2026);
		const vault = new SimulatedVault();
		const tracker = new FrameworkCountTracker();

		const folders = ['Notes', 'Frameworks/alpha', 'Frameworks/beta', '_internal/drafts', 'Custom/sub'];
		const frameworks = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
		let nextSeq = 1;

		const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];

		const randomCache = (): DiscoveryCacheEntry | null => {
			const roll = rand();
			if (roll < 0.14) return null; // unindexed / cache lag
			if (roll < 0.42) return ordinaryCache(`Ord ${nextSeq}`);
			if (roll < 0.50) return { frontmatter: undefined };
			if (roll < 0.56) {
				// relationship note
				const kind = pick(['crosswalk-edge', 'junction-note', 'mapping-set']);
				return {
					frontmatter: {
						kind,
						curie: `${pick(frameworks)}:rel-${nextSeq}`,
						subject_id: `${pick(frameworks)}:1`,
						object_id: `${pick(frameworks)}:2`,
						_crosswalker: { producer: { kind: 'cli' } },
					},
				};
			}
			if (roll < 0.62) {
				// curie without producer stamp (not counted)
				return { frontmatter: { curie: `${pick(frameworks)}:unstamped-${nextSeq}` } };
			}
			const fw = pick(frameworks);
			const removed = rand() < 0.15;
			const group = rand() < 0.15;
			const useSourceRefOnly = rand() < 0.2;
			return {
				frontmatter: {
					...(useSourceRefOnly ? {} : { curie: `${fw}:c-${nextSeq}` }),
					kind: 'concept',
					_crosswalker: {
						producer: { kind: pick(['plugin-engine', 'cli']) },
						...(useSourceRefOnly ? { source_ref: { curie: `${fw}:src-${nextSeq}` } } : {}),
						import_set: { id: `set-${Math.floor(rand() * 3)}` },
						...(removed ? { removed_from_source: { removed_at: '2026-12-26T00:00:00.000Z' } } : {}),
						...(group ? { generated_group: true } : {}),
					},
				},
			};
		};

		const applyRandomOp = (): boolean => {
			const op = rand();
			const allPaths = Array.from(vault.files.keys());

			if (op < 0.22 || allPaths.length === 0) {
				const ext = rand() < 0.9 ? '.md' : '.txt';
				const p = `${pick(folders)}/n-${nextSeq++}${ext}`;
				vault.files.set(p, ext === '.md' ? randomCache() : null);
				tracker.notePathCreated(p, false);
				return false;
			}
			if (op < 0.48) {
				const p = pick(allPaths);
				vault.files.set(p, p.endsWith('.md') ? randomCache() : null);
				tracker.notePathChanged(p);
				return false;
			}
			if (op < 0.64) {
				const oldPath = pick(allPaths);
				const newExt = rand() < 0.9 ? '.md' : '.txt';
				const newPath = `${pick(folders)}/r-${nextSeq++}${newExt}`;
				const cache = vault.files.get(oldPath) ?? null;
				vault.files.delete(oldPath);
				vault.files.set(newPath, rand() < 0.2 ? null : cache);
				tracker.notePathRenamed(newPath, oldPath, false);
				return false;
			}
			if (op < 0.78) {
				const p = pick(allPaths);
				vault.files.delete(p);
				tracker.notePathDeleted(p, false);
				if (rand() < 0.5) tracker.notePathDeleted(p, false);
				return false;
			}
			if (op < 0.88) {
				const unindexed = allPaths.filter((p) => p.endsWith('.md') && vault.files.get(p) === null);
				for (const p of unindexed) {
					if (rand() < 0.7) {
						let c = randomCache();
						if (c === null) c = ordinaryCache();
						vault.files.set(p, c);
						if (rand() < 0.5) tracker.notePathChanged(p);
					}
				}
				tracker.noteResolved();
				return false;
			}
			if (op < 0.94) {
				const srcFolder = pick(folders);
				const dstFolder = srcFolder.startsWith('_')
					? `Restored/${srcFolder.slice(1)}-${nextSeq++}`
					: `_archived/${srcFolder}-${nextSeq++}`;
				const prefix = `${srcFolder}/`;
				const toMove = allPaths.filter((p) => p.startsWith(prefix));
				for (const oldPath of toMove) {
					const rel = oldPath.slice(prefix.length);
					const newPath = `${dstFolder}/${rel}`;
					vault.files.set(newPath, vault.files.get(oldPath) ?? null);
					vault.files.delete(oldPath);
					if (rand() < 0.5) tracker.notePathRenamed(newPath, oldPath, false);
				}
				tracker.notePathRenamed(dstFolder, srcFolder, true);
				return true;
			}
			const srcFolder = pick(folders);
			const prefix = `${srcFolder}/`;
			const toDelete = allPaths.filter((p) => p.startsWith(prefix));
			for (const p of toDelete) {
				vault.files.delete(p);
				if (rand() < 0.5) tracker.notePathDeleted(p, false);
			}
			tracker.notePathDeleted(srcFolder, true);
			return true;
		};

		// Seed initial vault with some unindexed files (simulating startup indexing)
		for (let i = 0; i < 25; i++) {
			const path = `${pick(folders)}/seed-${nextSeq++}.md`;
			vault.files.set(path, randomCache());
		}
		expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());

		// Part 1: verify exact equality after EVERY single step, and zero full scans on file-level ops
		for (let step = 0; step < 500; step++) {
			vault.resetCounters();
			const wasFolderOp = applyRandomOp();
			const actual = tracker.flush(vault.access);
			const expected = vault.fullScanExpected();
			expect(actual).toEqual(expected);
			if (!wasFolderOp) expect(vault.fullScanCalls).toBe(0);
		}

		// Part 2: verify coalesced bursts of 2..8 operations before a single flush
		for (let burst = 0; burst < 100; burst++) {
			const burstLen = 2 + Math.floor(rand() * 7);
			for (let k = 0; k < burstLen; k++) applyRandomOp();
			expect(tracker.flush(vault.access)).toEqual(vault.fullScanExpected());
		}
	});
});
