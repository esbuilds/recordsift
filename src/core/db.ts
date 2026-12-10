import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatasetInfo, ParsedDataset, PersonDoc } from '../shared/types.ts';

export type Db = DatabaseSync;

export const DEFAULT_DB_PATH = resolve(import.meta.dirname, '../../data/recordsift.db');

export const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS datasets (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('demo','import')),
  file_name TEXT NOT NULL, sha256 TEXT NOT NULL, imported_at TEXT NOT NULL, summary TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS persons (
  id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  xref TEXT NOT NULL, doc TEXT NOT NULL, raw TEXT, name TEXT NOT NULL, sex TEXT,
  names_norm TEXT NOT NULL, places_norm TEXT NOT NULL,
  birth_lo REAL, birth_hi REAL, birth_json TEXT, death_json TEXT
);
CREATE INDEX IF NOT EXISTS persons_ds ON persons(dataset_id);
CREATE TABLE IF NOT EXISTS families (
  id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  xref TEXT NOT NULL, doc TEXT NOT NULL, raw TEXT
);
CREATE INDEX IF NOT EXISTS families_ds ON families(dataset_id);
CREATE TABLE IF NOT EXISTS parent_links (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL, parent_id TEXT NOT NULL, family_id TEXT NOT NULL,
  pedigree TEXT NOT NULL, pedigree_raw TEXT
);
CREATE INDEX IF NOT EXISTS parent_links_ds ON parent_links(dataset_id);
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  xref TEXT NOT NULL, doc TEXT NOT NULL, raw TEXT
);
CREATE INDEX IF NOT EXISTS sources_ds ON sources(dataset_id);
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  raw TEXT NOT NULL, label TEXT NOT NULL, lat REAL, lon REAL, coord_basis TEXT, coord_source TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS places_ds ON places(dataset_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS geocode_cache (
  provider TEXT NOT NULL, query TEXT NOT NULL, response TEXT NOT NULL, fetched_at TEXT NOT NULL,
  PRIMARY KEY (provider, query)
);
CREATE TABLE IF NOT EXISTS geocode_decision (
  id INTEGER PRIMARY KEY, dataset_id TEXT NOT NULL, place_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accepted','rejected')),
  candidate TEXT NOT NULL, osm_key TEXT NOT NULL, provider TEXT NOT NULL, query TEXT NOT NULL, query_key TEXT NOT NULL,
  decided_at TEXT NOT NULL, undone_at TEXT
);
CREATE INDEX IF NOT EXISTS geocode_decision_place ON geocode_decision(place_id);
-- The researcher's own review marks (see checkup.ts). Kept apart from imported data and deliberately without a
-- foreign key to datasets: a re-import deletes and rewrites the dataset rows, and these must survive it.
-- fact_key and finding_key are built from record identifiers and the fact's own values, not from row positions.
CREATE TABLE IF NOT EXISTS fact_review (
  dataset_id TEXT NOT NULL, fact_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('unreviewed','working_theory','proven','disproven')),
  note TEXT NOT NULL DEFAULT '', owner_key TEXT NOT NULL, label TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, fact_key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS finding_review (
  dataset_id TEXT NOT NULL, finding_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('needs_research','reviewed_fine','intentional')),
  note TEXT NOT NULL DEFAULT '', owner_key TEXT NOT NULL, label TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, finding_key)
) WITHOUT ROWID;
`;

export function openDb(path = process.env.RECORDSIFT_DB ?? DEFAULT_DB_PATH, opts: { readOnly?: boolean } = {}): Db {
  if (opts.readOnly) {
    if (!existsSync(path)) throw new Error(`No database at ${path}. Choose a .ged or .zip family tree file, or the database the app created.`);
    return new DatabaseSync(path, { readOnly: true });
  }
  if (path !== ':memory:') {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(path);
  if (path !== ':memory:') {
    try { chmodSync(path, 0o600); } catch { /* best effort on filesystems without POSIX modes */ }
  }
  initSchema(db);
  db.exec('PRAGMA journal_mode = WAL;');
  return db;
}

/** Lowercase, strip diacritics and a few letters that do not decompose, for accent-insensitive search. */
export function norm(s: string): string {
  return s
    .normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[łŁ]/g, 'l').replace(/[øØ]/g, 'o').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss').replace(/[đĐ]/g, 'd')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

export function lifeEvents(p: PersonDoc) {
  // First dated event of the tag, else the first undated one. Competing values stay in p.events and are flagged by research checks.
  const pick = (tag: string) =>
    p.events.find((e) => e.tag === tag && e.date && e.date.kind !== 'unknown') ?? p.events.find((e) => e.tag === tag) ?? null;
  return { birth: pick('BIRT'), death: pick('DEAT') };
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function commitImport(db: Db, parsed: ParsedDataset, opts: { id: string; name: string; kind: 'demo' | 'import' }): DatasetInfo {
  const importedAt = new Date().toISOString();
  return tx(db, () => {
    // Keep coordinates the user assigned by hand, or accepted from a lookup, when the same file is re-imported.
    const manual = db.prepare(`SELECT id, lat, lon, coord_basis, coord_source, updated_at FROM places WHERE dataset_id = ? AND coord_source IN ('manual','geocoder')`).all(opts.id) as any[];
    db.prepare('DELETE FROM datasets WHERE id = ?').run(opts.id);
    db.prepare('INSERT INTO datasets (id, name, kind, file_name, sha256, imported_at, summary) VALUES (?,?,?,?,?,?,?)')
      .run(opts.id, opts.name, opts.kind, parsed.summary.fileName, parsed.summary.sha256, importedAt, JSON.stringify(parsed.summary));

    const placeRaw = new Map(parsed.places.map((p) => [p.id, p.raw]));
    const insP = db.prepare(`INSERT INTO persons (id, dataset_id, xref, doc, raw, name, sex, names_norm, places_norm, birth_lo, birth_hi, birth_json, death_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const p of parsed.persons) {
      const { birth, death } = lifeEvents(p);
      const places = [...new Set(p.events.map((e) => e.place && placeRaw.get(e.place.id)).filter(Boolean) as string[])];
      insP.run(
        p.id, opts.id, p.xref, JSON.stringify(p), parsed.rawRecords.get(p.id)?.text ?? null,
        p.names[0].full, p.sex[0] ?? null,
        p.names.map((n) => norm(n.full)).join(' | '), norm(places.join(' | ')),
        birth?.date?.lo ?? null, birth?.date?.hi ?? null,
        birth?.date ? JSON.stringify(birth.date) : null, death?.date ? JSON.stringify(death.date) : null,
      );
    }
    const insF = db.prepare('INSERT INTO families (id, dataset_id, xref, doc, raw) VALUES (?,?,?,?,?)');
    for (const f of parsed.families) insF.run(f.id, opts.id, f.xref, JSON.stringify(f), parsed.rawRecords.get(f.id)?.text ?? null);
    const insL = db.prepare('INSERT INTO parent_links (dataset_id, child_id, parent_id, family_id, pedigree, pedigree_raw) VALUES (?,?,?,?,?,?)');
    for (const l of parsed.parentLinks) insL.run(opts.id, l.childId, l.parentId, l.familyId, l.pedigree, l.pedigreeRaw ?? null);
    const insS = db.prepare('INSERT INTO sources (id, dataset_id, xref, doc, raw) VALUES (?,?,?,?,?)');
    for (const s of parsed.sources) insS.run(s.id, opts.id, s.xref, JSON.stringify(s), parsed.rawRecords.get(s.id)?.text ?? null);
    const insPl = db.prepare('INSERT INTO places (id, dataset_id, raw, label, lat, lon, coord_basis, coord_source, updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const p of parsed.places) insPl.run(p.id, opts.id, p.raw, p.label, p.lat, p.lon, p.coordBasis, p.coordSource, null);
    const keep = db.prepare(`UPDATE places SET lat = ?, lon = ?, coord_basis = ?, coord_source = ?, updated_at = ? WHERE id = ? AND dataset_id = ?`);
    for (const m of manual) keep.run(m.lat, m.lon, m.coord_basis, m.coord_source, m.updated_at, m.id, opts.id);
    // Lookup decisions follow their place; drop the ones whose place is no longer in the file.
    db.prepare('DELETE FROM geocode_decision WHERE dataset_id = ? AND place_id NOT IN (SELECT id FROM places WHERE dataset_id = ?)').run(opts.id, opts.id);

    return { id: opts.id, name: opts.name, kind: opts.kind, fileName: parsed.summary.fileName, sha256: parsed.summary.sha256, importedAt, summary: parsed.summary };
  });
}

export function listDatasets(db: Db): DatasetInfo[] {
  return (db.prepare('SELECT * FROM datasets ORDER BY kind DESC, imported_at DESC').all() as any[]).map((r) => ({
    id: r.id, name: r.name, kind: r.kind, fileName: r.file_name, sha256: r.sha256, importedAt: r.imported_at, summary: JSON.parse(r.summary),
  }));
}

export function deleteDataset(db: Db, id: string): boolean {
  return tx(db, () => {
    const deleted = Number(db.prepare('DELETE FROM datasets WHERE id = ?').run(id).changes) > 0;
    // Lookup history holds place text from the dataset, so it goes too. Cached answers are kept only
    // while a decision in another dataset still refers to them.
    db.prepare('DELETE FROM geocode_decision WHERE dataset_id = ?').run(id);
    if (deleted) db.prepare('DELETE FROM geocode_cache WHERE NOT EXISTS (SELECT 1 FROM geocode_decision d WHERE d.provider = geocode_cache.provider AND d.query_key = geocode_cache.query)').run();
    return deleted;
  });
}

export function getSetting(db: Db, key: string): string | null {
  return ((db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value) ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** Creates every table and index. Shared by openDb and any other database backend (for example a browser build). */
export function initSchema(db: Pick<Db, 'exec'>) {
  db.exec(SCHEMA);
}
