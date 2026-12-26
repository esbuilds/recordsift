// Shared domain model used by the importer, services, HTTP API, MCP server and UI.

export type DateKind =
  | 'exact' // a stated calendar date at day, month or year precision
  | 'approximate' // ABT / CAL / EST
  | 'before'
  | 'after'
  | 'range' // BET x AND y: happened at one unknown point inside the range
  | 'period' // FROM x TO y: lasted across the interval
  | 'unknown' // no date given
  | 'unparsed'; // text we could not interpret; raw is kept

export interface DatePoint { y: number; m?: number; d?: number }

export interface ParsedDate {
  kind: DateKind;
  raw: string;
  qualifier?: string; // ABT, CAL, EST, INT ...
  start?: DatePoint;
  end?: DatePoint;
  /**
   * As stated in the file: GREGORIAN, JULIAN, HEBREW or FRENCH_R. lo/hi are always Gregorian.
   * A Julian `start`/`end` is as written. For HEBREW and FRENCH_R, `start`/`end` are the Gregorian equivalents
   * (a Hebrew year is not a Gregorian year); the date as written is in `raw` and `label`.
   */
  calendar?: string;
  phrase?: string; // INT (phrase), a bare (phrase), or GEDCOM 7 DATE.PHRASE
  /** earliest decimal year the statement allows; null = unbounded */
  lo: number | null;
  /** latest decimal year the statement allows; null = unbounded */
  hi: number | null;
  label: string;
  note?: string;
}

/** Where a value came from. 'stated' = present in the imported file. 'calculated' = derived by this app. */
export type Basis = 'stated' | 'calculated';

export type Pedigree = 'birth' | 'adopted' | 'foster' | 'step' | 'sealing' | 'other' | 'unspecified';

export interface Citation {
  id: string;
  sourceId: string | null; // null for inline (free-text) citations
  sourceXref?: string;
  page?: string;
  quality?: string; // QUAY 0-3 as written
  text?: string; // untrusted imported text
  notes: string[];
  line: number;
}

export interface Name {
  id: string;
  full: string;
  given?: string;
  surname?: string;
  type?: string; // birth, aka, married ... as written
  primary: boolean;
  citations: Citation[];
}

export interface PlaceRef { id: string; raw: string }

export interface Event {
  id: string;
  ownerKind: 'person' | 'family';
  ownerId: string;
  tag: string; // GEDCOM tag, e.g. BIRT
  label: string; // human label
  type?: string; // TYPE sub-tag text
  value?: string; // e.g. occupation text
  date: ParsedDate | null;
  place: PlaceRef | null;
  age?: string;
  cause?: string;
  citations: Citation[];
  notes: string[]; // untrusted imported text
  line: number;
  basis: Basis;
}

export interface Extra { line: number; path: string; value: string }

export interface PersonDoc {
  id: string;
  xref: string;
  sex: string[]; // all SEX values as written (more than one = conflict)
  names: Name[];
  events: Event[];
  citations: Citation[]; // record-level SOUR
  notes: string[];
  extras: Extra[]; // unsupported sub-structures, preserved verbatim
  /** Tags whose pointer was GEDCOM 7 `@VOID@` (e.g. FAMC): the file says the record exists but does not include it. */
  explicitUnknown?: string[];
  line: number;
}

export interface FamilyDoc {
  id: string;
  xref: string;
  partners: string[]; // person ids (HUSB/WIFE as written; no gender assumptions beyond the tag)
  partnerRoles: Record<string, string>; // personId -> HUSB | WIFE
  children: string[];
  events: Event[];
  citations: Citation[];
  notes: string[];
  extras: Extra[];
  /** Roles whose pointer was GEDCOM 7 `@VOID@` (HUSB, WIFE, CHIL): explicitly unknown, as opposed to simply not recorded. */
  explicitUnknown?: string[];
  line: number;
}

export interface ParentLink {
  childId: string;
  parentId: string;
  familyId: string;
  pedigree: Pedigree;
  pedigreeRaw?: string; // as written; a GEDCOM 7 PEDI.PHRASE is appended in parentheses
}

export interface SourceDoc {
  id: string;
  xref: string;
  title?: string;
  author?: string;
  publication?: string;
  text?: string;
  repository?: string;
  notes: string[];
  extras: Extra[];
  line: number;
}

export interface PlaceDoc {
  id: string;
  raw: string;
  label: string;
  lat: number | null;
  lon: number | null;
  coordBasis: string | null; // e.g. "MAP/LATI/LONG in imported file", or the user's stated basis
  coordSource: 'import' | 'manual' | 'geocoder' | 'gazetteer' | null; // gazetteer: matched by name in the UI, never stored
}

export type Severity = 'error' | 'warning' | 'info';
export interface ImportWarning { severity: Severity; code: string; message: string; line?: number; xref?: string }

export interface ImportStats {
  people: number;
  families: number;
  events: number;
  sources: number;
  citations: number;
  notes: number;
  places: number;
  placesWithCoordinates: number;
  lines: number;
}

export interface ImportSummary {
  fileName: string;
  sha256: string;
  bytes: number;
  encoding: string;
  gedcomVersion: string | null;
  producedBy: string | null;
  stats: ImportStats;
  supportedFeatures: Record<string, number>; // tag/feature -> count
  unsupportedTags: Record<string, number>; // preserved but not interpreted
  warnings: ImportWarning[];
  warningCounts: Record<Severity, number>;
}

export interface ParsedDataset {
  summary: ImportSummary;
  persons: PersonDoc[];
  families: FamilyDoc[];
  parentLinks: ParentLink[];
  sources: SourceDoc[];
  places: PlaceDoc[];
  rawRecords: Map<string, { text: string; line: number }>; // entity id -> original GEDCOM lines
}

export interface DatasetInfo {
  id: string;
  name: string;
  kind: 'demo' | 'import';
  fileName: string;
  sha256: string;
  importedAt: string;
  summary: ImportSummary;
}

/** Compact person reference used in lists, search results and graph nodes. */
export interface PersonRef {
  id: string;
  xref: string;
  name: string;
  /** Surname of the primary name as the file gives it (SURN, or the part between slashes). Null when the name has none. */
  surname: string | null;
  sex: string | null;
  birth: ParsedDate | null;
  death: ParsedDate | null;
  /** True when any death, burial or cremation event exists, dated or not. Used by the possibly-living rule. */
  deathRecorded: boolean;
  /** Calculated by the shared rule in src/shared/living.ts from the whole record, marriages and close relatives included. */
  possiblyLiving: boolean;
}

export interface Finding {
  rule: string;
  category: 'needs review' | 'missing evidence' | 'import problem';
  severity: 'review' | 'info';
  personIds: string[];
  factIds: string[];
  explanation: string;
}

/** One fact referenced by a finding, with enough detail to show it without another request. */
export interface FindingFact {
  id: string;
  ownerKind: 'person' | 'family';
  ownerId: string;
  tag: string;
  label: string;
  date: ParsedDate | null;
  place: string | null; // raw place text
  citations: number;
  line: number;
}
