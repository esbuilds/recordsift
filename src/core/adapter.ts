// Boundary for where family records come from. Today the only implementation reads a GEDCOM file the
// user supplies. A future live-service adapter (for example Ancestry) would implement the same interface
// behind the trust boundary described in docs/ARCHITECTURE.md, "Future Ancestry adapter".
// Nothing here connects to any network service.
import { parseGedcom, ImportError, LIMITS } from './gedcom.ts';
import { extractGedcom, GedzipError, isZip, type GedzipResult } from './gedzip.ts';
import type { ImportWarning, ParsedDataset } from '../shared/types.ts';

export interface RecordSourceAdapter {
  /** Stable id, also recorded as import provenance. */
  readonly id: string;
  /** What the adapter can do. A live adapter starts read-only. */
  readonly capabilities: { readOnly: true; network: boolean };
  /** Produce a dataset for preview. Must not write to the database; commit happens separately after the user confirms. */
  load(input: { bytes: Uint8Array; fileName: string }): Promise<ParsedDataset>;
}

export const gedcomFileAdapter: RecordSourceAdapter = {
  id: 'gedcom-file',
  capabilities: { readOnly: true, network: false },
  load: async ({ bytes, fileName }) => {
    // A zip is recognised by its first bytes, never by the file name.
    if (!isZip(bytes)) return parseGedcom(bytes, fileName);
    let zip: GedzipResult;
    try {
      zip = await extractGedcom(bytes, { maxGedcomBytes: LIMITS.maxBytes });
    } catch (e) {
      // Size and ratio refusals are limits (413); a zip with no or several .ged files, or a damaged one, is a bad request (400).
      if (e instanceof GedzipError) throw new ImportError(e.message, /the limit is|byte limit|expand more than/i.test(e.message) ? 413 : 400);
      throw e;
    }
    return parseZipEntry(zip, fileName);
  },
};

/** Parse the GEDCOM taken out of a zip, named after both files, with the notes about the archive first. */
export function parseZipEntry(zip: GedzipResult, fileName: string): ParsedDataset {
  const zipName = (fileName.split(/[\\/]/).pop() ?? fileName).slice(0, 120);
  const parsed = parseGedcom(zip.bytes, `${zip.entryName} (in ${zipName})`.slice(0, 255));
  const notes = zipWarnings(zip);
  parsed.summary.warnings.unshift(...notes);
  for (const w of notes) parsed.summary.warningCounts[w.severity]++;
  return parsed;
}

/** Preview notes that say which entry was read and what was left in the archive. */
export function zipWarnings(zip: GedzipResult): ImportWarning[] {
  const o = zip.others;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const out: ImportWarning[] = [{
    severity: 'info', code: 'zip_archive',
    // The entry name is quoted so the privacy mask, which hides quoted text in warnings, covers it.
    message: `Read "${zip.entryName.replace(/"/g, "'")}" from a zip archive (${zip.layout === 'gedzip' ? 'GEDZIP layout, gedcom.ged at the root' : 'the only GEDCOM file in it'}). ${o.files === 0 ? 'The archive holds nothing else.' : `${n(o.files, 'other file', 'other files')} in the archive ${o.files === 1 ? 'was' : 'were'} not opened, imported or stored.`}`,
  }];
  if (o.media > 0) {
    const kinds = Object.entries(o.mediaExtensions).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} .${k}`).join(', ');
    out.push({
      severity: 'info', code: 'zip_media_not_imported',
      message: `${n(o.media, 'media file', 'media files')} in the archive (${kinds}) ${o.media === 1 ? 'was' : 'were'} counted but not imported. Media references in the tree are kept as written and still point at the files in your zip.`,
    });
  }
  if (o.unsafeNames > 0) out.push({ severity: 'warning', code: 'zip_unsafe_names', message: `${n(o.unsafeNames, 'entry', 'entries')} in the archive ${o.unsafeNames === 1 ? 'has' : 'have'} an unsafe path (absolute, or containing ".."). Nothing was extracted, so no file was written anywhere.` });
  return out;
}
