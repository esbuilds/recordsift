// Compatibility corpus: one synthetic file per source program, each modelled on that program's publicly documented
// GEDCOM structure and vendor tags (the references are in every file's HEAD.NOTE and in docs/COMPATIBILITY.md).
// None of these is a real export and every person is invented. The assertions say what Recordsift reads, and which
// vendor structures it keeps verbatim without interpreting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import * as S from '../src/core/service.ts';
import type { ParsedDataset, PersonDoc } from '../src/shared/types.ts';

const DIR = new URL('../fixtures/compat/', import.meta.url);
const FILES = ['ancestry', 'rootsmagic-familysearch', 'myheritage', 'gramps', 'ftm', 'legacy', 'gedcom7'] as const;
const load = (name: (typeof FILES)[number]) => parseGedcom(readFileSync(new URL(`${name}.ged`, DIR)), `${name}.ged`, 'c');
const person = (d: ParsedDataset, xref: string) => { const p = d.persons.find((x) => x.xref === `@${xref}@`); assert.ok(p, `person ${xref}`); return p; };
const ev = (p: PersonDoc, tag: string) => { const e = p.events.find((x) => x.tag === tag); assert.ok(e, `${p.xref} ${tag}`); return e; };
const links = (d: ParsedDataset) => d.parentLinks.map((l) => `${l.childId.slice(2)}<${l.parentId.slice(2)}:${l.pedigree}@${l.familyId.split(':').pop()}`).sort();
const extra = (p: { extras: { path: string; value: string }[] }, path: string) => p.extras.filter((x) => x.path === path).map((x) => x.value);
/** Every listed path is counted as kept-not-interpreted, with the given number of occurrences. */
const kept = (d: ParsedDataset, want: Record<string, number>) => { for (const [k, n] of Object.entries(want)) assert.equal(d.summary.unsupportedTags[k], n, `unsupportedTags[${k}]`); };
const counts = (d: ParsedDataset) => { const s = d.summary.stats; return [s.people, s.families, s.sources, s.citations, s.events]; };
const noProblems = (d: ParsedDataset, info: string[] = []) => {
  assert.equal(d.summary.warningCounts.error, 0);
  assert.equal(d.summary.warningCounts.warning, 0);
  assert.deepEqual(d.summary.warnings.map((w) => w.code), info);
};

test('the corpus is complete, synthetic, and cites where its structure comes from', () => {
  assert.deepEqual(readdirSync(DIR).filter((f) => f.endsWith('.ged')).sort(), FILES.map((f) => `${f}.ged`).sort());
  const doc = readFileSync(new URL('../docs/COMPATIBILITY.md', import.meta.url), 'utf8');
  for (const f of FILES) {
    const text = readFileSync(new URL(`${f}.ged`, DIR), 'latin1');
    assert.match(text, /^1 NOTE SYNTHETIC COMPATIBILITY FIXTURE\. Every person/m, f);
    assert.match(text, /^2 CONT .*https:\/\/gedcom\.io\/specifications\//m, `${f} cites the GEDCOM specification`);
    assert.ok((text.match(/https:\/\//g) ?? []).length >= 2 || f === 'gedcom7', `${f} cites its sources`);
    assert.ok(doc.includes(`fixtures/compat/${f}.ged`), `docs/COMPATIBILITY.md lists ${f}.ged`);
  }
  assert.match(doc, /synthetic files modelled on the spec, not real exports/);
});

test('every file imports into the database and can be searched', () => {
  const db = openDb(':memory:');
  for (const f of FILES) {
    const d = parseGedcom(readFileSync(new URL(`${f}.ged`, DIR)), `${f}.ged`, `c_${f.replace(/-/g, '_')}`);
    const info = commitImport(db, d, { id: `c_${f.replace(/-/g, '_')}`, name: f, kind: 'import' });
    assert.equal(info.summary.stats.people, d.persons.length);
    const first = d.persons[0];
    const r = S.searchPeople(db, { datasetId: info.id, query: first.names[0].surname! });
    assert.ok(r.results.some((x) => x.person.id === first.id), f);
    assert.equal(S.getPerson(db, first.id).provenance.raw?.startsWith(`0 ${first.xref} INDI`), true, `${f}: original lines kept`);
  }
  db.close();
});

test('Ancestry: people, family, dates and citations are read; _APID, tags and media links are kept', () => {
  const d = load('ancestry');
  noProblems(d);
  assert.equal(d.summary.gedcomVersion, '5.5.1');
  assert.equal(d.summary.producedBy, 'Ancestry.com Family Trees');
  assert.deepEqual(counts(d), [4, 1, 2, 4, 8]);
  assert.deepEqual(links(d), ['I100000000003<I100000000001:unspecified@F1', 'I100000000003<I100000000002:unspecified@F1', 'I100000000004<I100000000001:unspecified@F1', 'I100000000004<I100000000002:unspecified@F1'], 'no PEDI in the file, so the link type is "unspecified", never assumed to be birth');
  const alder = person(d, 'I100000000001');
  // Ancestry writes lower-case qualifiers and mixed-case months.
  assert.deepEqual([ev(alder, 'BIRT').date?.kind, ev(alder, 'BIRT').date?.label], ['approximate', 'about 1850']);
  assert.deepEqual([ev(alder, 'DEAT').date?.kind, ev(alder, 'DEAT').date?.label], ['exact', '12 Mar 1911']);
  assert.deepEqual([ev(person(d, 'I100000000002'), 'DEAT').date?.kind, ev(person(d, 'I100000000002'), 'DEAT').date?.hi], ['after', null]);
  const cite = ev(alder, 'RESI').citations[0];
  assert.equal(cite.sourceXref, '@S2@');
  assert.equal(cite.page, 'Year: 1900; Census Place: Boston Ward 6, Suffolk, Massachusetts; Page: 4');
  assert.equal(d.sources.find((s) => s.xref === '@S2@')?.title, '1900 Example Census (synthetic)');
  assert.equal(d.sources[0].repository, 'Ancestry.com', 'REPO pointer resolved to its name');
  assert.equal(d.families[0].events[0].citations.length, 1, 'marriage citation');
  // Kept verbatim, not interpreted.
  kept(d, { 'INDI.BIRT.SOUR._APID': 2, 'INDI.RESI.SOUR._APID': 1, 'FAM.MARR.SOUR._APID': 1, 'SOUR._APID': 2, 'INDI._MTTAG': 3, _MTTAG: 2, 'INDI._ORIG': 1, 'INDI._DEST': 1, 'INDI.OBJE': 1, OBJE: 1 });
  assert.deepEqual(extra(alder, 'INDI.BIRT.SOUR._APID'), ['1,70001::1000001']);
  assert.deepEqual(extra(alder, 'INDI._MTTAG'), ['@T14@'], 'the tag pointer is kept; the tag name in the _MTTAG record is not joined to the person');
  assert.equal(d.summary.warnings.some((w) => w.code === 'unresolved_reference'), false, 'pointers to _MTTAG and OBJE records are not reported as broken');
});

test('RootsMagic with FamilySearch ids: qualifiers, QUAY and PEDI are read; templates, ids and LDS ordinances are kept', () => {
  const d = load('rootsmagic-familysearch');
  noProblems(d);
  assert.equal(d.summary.producedBy, 'RootsMagic');
  assert.deepEqual(counts(d), [4, 1, 2, 3, 8]);
  assert.deepEqual(links(d), ['I3<I1:unspecified@F1', 'I3<I2:unspecified@F1', 'I4<I1:adopted@F1', 'I4<I2:adopted@F1']);
  const ansel = person(d, 'I1');
  assert.deepEqual([ev(ansel, 'BIRT').date?.kind, ev(ansel, 'BIRT').date?.lo, ev(ansel, 'BIRT').date?.hi], ['before', null, 1803]);
  assert.equal(ev(ansel, 'CHR').date?.label, '14 Feb 1803');
  assert.deepEqual([ev(ansel, 'DEAT').date?.kind, ev(ansel, 'DEAT').date?.lo, ev(ansel, 'DEAT').date?.hi], ['range', 1871, 1882]);
  assert.deepEqual([ev(person(d, 'I2'), 'BIRT').date?.kind, ev(person(d, 'I2'), 'BIRT').date?.qualifier], ['approximate', 'CAL']);
  assert.equal(ev(person(d, 'I2'), 'BURI').date?.label, '2 Nov 1869');
  assert.deepEqual(ev(ansel, 'BIRT').citations.map((c) => [c.sourceXref, c.page, c.quality]), [['@S1@', 'Baptisms 1800-1812, p. 7, no. 31', '2']]);
  assert.equal(ev(ansel, 'CHR').citations[0].quality, '3');
  kept(d, { 'INDI._FSFTID': 4, 'INDI._UID': 3, 'FAM._UID': 1, 'SOUR._UID': 2, 'INDI._WEBTAG': 1, 'INDI.BIRT.SOUR._TMPLT': 1, 'SOUR._TMPLT': 1, 'SOUR._SUBQ': 1, 'SOUR._BIBL': 1, 'INDI.BAPL': 1, 'INDI.SLGC': 1 });
  assert.deepEqual(extra(ansel, 'INDI._FSFTID'), ['XQ11-AAA']);
  assert.deepEqual(extra(ansel, 'INDI._WEBTAG.URL'), ['https://example.invalid/tree/person/XQ11-AAA']);
  assert.deepEqual(extra(ansel, 'INDI.BAPL.DATE'), ['4 MAY 1994'], 'LDS ordinances are kept as written and are not events on the timeline');
  assert.equal(ansel.events.some((e) => e.tag === 'BAPL'), false);
  assert.deepEqual(extra(d.sources[0], 'SOUR._TMPLT.FIELD.NAME'), ['Footnote', 'Bibliography']);
});

test('MyHeritage: accented text, FROM/TO, EST, citation text are read; per-fact ids, _UPD, photos and albums are kept', () => {
  const d = load('myheritage');
  noProblems(d);
  assert.equal(d.summary.encoding, 'UTF-8');
  assert.equal(d.summary.producedBy, 'MYHERITAGE');
  assert.deepEqual(counts(d), [3, 1, 1, 1, 8]);
  assert.deepEqual(links(d), ['I500001<I500002:unspecified@F500001', 'I500001<I500003:unspecified@F500001']);
  const asa = person(d, 'I500001');
  assert.equal(asa.names[0].full, 'Åsa Lindholm-Vale');
  assert.equal(ev(asa, 'BIRT').place?.raw, 'Göteborg, Västra Götaland, Sweden');
  const even = ev(asa, 'EVEN');
  assert.deepEqual([even.type, even.value, even.date?.kind, even.date?.lo, even.date?.hi], ['Immigration note', 'Emigrated with her parents', 'period', 1909, 1911]);
  assert.deepEqual([ev(asa, 'DEAT').cause, ev(asa, 'DEAT').age], ['Pneumonia', '87']);
  assert.deepEqual([ev(person(d, 'I500003'), 'BIRT').date?.kind, ev(person(d, 'I500003'), 'BIRT').date?.qualifier], ['approximate', 'EST']);
  // "1 DEAT Y": a death is recorded with no date. That is a fact, and it means the person is not treated as living.
  assert.equal(ev(person(d, 'I500002'), 'DEAT').date, null);
  assert.equal(d.families[0].events[0].date?.label, 'May 1900');
  const cite = ev(asa, 'BIRT').citations[0];
  assert.deepEqual([cite.page, cite.quality, cite.text], ['Födelsebok C:9, p. 114', '3', 'Åsa, dotter till arbetaren Edvin (synthetic transcript)']);
  kept(d, { 'INDI._UPD': 3, 'FAM._UPD': 1, 'SOUR._UPD': 1, 'INDI.RIN': 3, 'INDI._UID': 3, 'INDI.BIRT._UID': 3, 'INDI.BIRT.RIN': 3, 'INDI.NAME._AKA': 1, 'INDI.OBJE': 1, 'INDI.PERSONALPHOTO': 1, _ALBUM: 1, 'INDI.BIRT.SOUR.DATA.DATE': 1, 'INDI.BIRT.SOUR.EVEN': 1 });
  assert.deepEqual(extra(asa, 'INDI.NAME._AKA'), ['Osa Vale'], '_AKA is kept on the record but is not an alternate name, so a search for "Osa" will not find her');
  assert.equal(asa.names.length, 1);
  assert.deepEqual(extra(asa, 'INDI.OBJE._PHOTO_RIN'), ['MH:P500001']);
});

test('Gramps: name pieces, alternate name, map coordinates, Julian and French Republican dates, _FREL/_MREL are read', () => {
  const d = load('gramps');
  noProblems(d);
  assert.equal(d.summary.producedBy, 'Gramps');
  assert.deepEqual(counts(d), [4, 1, 1, 1, 9]);
  // Luc has PEDI birth on FAMC. Odile has _FREL Step and _MREL birth under FAM.CHIL: a different link type per parent.
  assert.deepEqual(links(d), ['I0003<I0001:birth@F0001', 'I0003<I0002:birth@F0001', 'I0004<I0001:birth@F0001', 'I0004<I0002:step@F0001']);
  const m = person(d, 'I0001');
  assert.deepEqual(m.names.map((n) => [n.full, n.given, n.surname, n.type ?? null, n.primary]), [['Marguerite Anne Dubois-Lachance', 'Marguerite Anne', 'Dubois-Lachance', null, true], ['Margaret Wood', 'Margaret', 'Wood', 'aka', false]]);
  assert.equal(ev(m, 'BIRT').type, 'Birth of Marguerite');
  const place = d.places.find((p) => p.raw.startsWith('Trois-Rivières'))!;
  assert.deepEqual([place.lat, place.lon, place.coordSource], [46.35, -72.55, 'import']);
  assert.equal(d.summary.stats.placesWithCoordinates, 1);
  // INT keeps its phrase and is not presented as an exact date.
  assert.deepEqual([ev(m, 'EVEN').type, ev(m, 'EVEN').date?.kind, ev(m, 'EVEN').date?.phrase], ['Confirmation', 'approximate', 'estimated from the usual age']);
  const deat = ev(m, 'DEAT').date!;
  assert.deepEqual([deat.calendar, deat.raw, Math.floor(deat.lo!)], ['FRENCH_R', '@#DFRENCH R@ 11 NIVO 12', 1804]);
  const jb = ev(person(d, 'I0002'), 'BIRT').date!;
  assert.deepEqual([jb.calendar, jb.start], ['JULIAN', { y: 1750, m: 1, d: 20 }], 'a Julian date stays as written; only the sort position is converted');
  const fact = ev(m, 'FACT');
  assert.deepEqual([fact.type, fact.value], ['Eye colour', 'brown']);
  const cite = ev(m, 'BIRT').citations[0];
  assert.deepEqual([cite.sourceXref, cite.page, cite.quality], ['@S0001@', 'folio 22 recto', '3']);
  assert.equal(d.sources[0].repository, 'Example archive');
  kept(d, { 'INDI.NAME._RUFNAME': 1, 'INDI.NAME.NICK': 1, 'INDI._UID': 1, 'INDI.CHAN': 4, 'FAM.CHAN': 1, 'SOUR.CHAN': 1, 'SOUR.ABBR': 1, 'INDI.BIRT.SOUR.DATA.DATE': 1 });
  assert.equal(d.summary.unsupportedTags['FAM.CHIL._FREL'], undefined, '_FREL/_MREL are interpreted, so they are not in the kept list');
});

test('Family Tree Maker: per-parent _FREL/_MREL across two families are read; custom facts are kept, not shown as events', () => {
  const d = load('ftm');
  noProblems(d);
  assert.equal(d.summary.producedBy, 'FTM');
  assert.deepEqual(counts(d), [5, 2, 1, 1, 12]);
  // Yorick is a child in both families: natural to both parents in F1, natural to his father and step to his wife in F2.
  assert.deepEqual(links(d), ['I4<I1:birth@F1', 'I4<I1:birth@F2', 'I4<I2:birth@F1', 'I4<I3:step@F2', 'I5<I1:adopted@F2', 'I5<I3:adopted@F2']);
  assert.equal(d.parentLinks.find((l) => l.childId === 'c:I4' && l.parentId === 'c:I3')?.pedigreeRaw, 'Step');
  const t = person(d, 'I1');
  assert.equal(ev(t, 'BIRT').date?.label, '5 May 1840');
  assert.deepEqual([ev(person(d, 'I2'), 'BIRT').date?.kind, ev(person(d, 'I2'), 'BIRT').date?.raw], ['approximate', 'Abt. 1845']);
  assert.equal(ev(person(d, 'I5'), 'DEAT').date?.kind, 'unknown', '"Unknown" typed into a date field is an unknown date, not text to parse');
  assert.deepEqual(ev(t, 'BIRT').citations.map((c) => [c.sourceXref, c.page]), [['@S1@', 'Vol. 2, p. 88']]);
  kept(d, { 'INDI._MILT': 1, 'INDI._DEG': 1, 'INDI._ELEC': 1, 'INDI._EMPLOY': 1, 'INDI._DCAUSE': 1, 'INDI._MDCL': 1, 'INDI._PHOTO': 1, 'INDI.NAME._AKA': 1, 'INDI.NAME._MARNM': 1, 'FAM._SEPR': 1, 'FAM._MSTAT': 1, 'FAM._MEND': 1, 'INDI.BIRT.SOUR._APID': 1, 'INDI.BIRT.SOUR._LINK': 1, 'SOUR._APID': 1 });
  // Honest limit: military service has a date and place in the file, but Recordsift does not show it on the timeline.
  assert.deepEqual([extra(t, 'INDI._MILT'), extra(t, 'INDI._MILT.DATE')], [['Private, 1st Example Infantry'], ['BET 1861 AND 1864']]);
  assert.deepEqual(t.events.map((e) => e.tag), ['BIRT', 'DEAT']);
  assert.deepEqual(extra(person(d, 'I2'), 'INDI.NAME._MARNM'), ['Wilhelmina Brambleton']);
  assert.equal(person(d, 'I2').names.length, 1, 'a married name in _MARNM is kept but is not searchable as a name');
  assert.deepEqual(extra(d.families[1], 'FAM._SEPR.DATE'), ['1880']);
});

test('Legacy: ANSI text, impossible date, foster links are read; to-dos, privacy flags, tags and definitions are kept', () => {
  const d = load('legacy');
  noProblems(d, ['unparsed_date']);
  assert.equal(d.summary.encoding, 'Windows-1252', 'CHAR ANSI is read as Windows-1252');
  assert.equal(person(d, 'I2').notes[0], 'Née Thistlewood; kept a café in Halifax.');
  assert.equal(d.summary.producedBy, 'Legacy');
  assert.deepEqual(counts(d), [5, 2, 1, 1, 13]);
  assert.deepEqual(links(d), ['I3<I1:birth@F1', 'I3<I2:birth@F1', 'I4<I1:foster@F1', 'I4<I2:foster@F1']);
  assert.equal(d.parentLinks[0].pedigreeRaw, 'Biological');
  const ig = person(d, 'I1');
  // 30 February does not exist. The text is kept and shown as written; no date is guessed.
  assert.deepEqual([ev(ig, 'DEAT').date?.kind, ev(ig, 'DEAT').date?.raw, ev(ig, 'DEAT').date?.lo], ['unparsed', '30 FEB 1941', null]);
  assert.deepEqual([ev(ig, 'OCCU').value, ev(ig, 'OCCU').date?.kind, ev(ig, 'OCCU').date?.label], ['Lighthouse keeper', 'period', 'from 1895 to 1920']);
  assert.deepEqual(ev(ig, 'BIRT').citations.map((c) => [c.page, c.quality]), [['Register 4, entry 210', '3']]);
  assert.deepEqual(person(d, 'I3').sex, ['U']);
  assert.deepEqual(d.families[1].children, [], 'the _NONE family has no children');
  kept(d, { 'INDI._TODO': 1, 'INDI._TAG': 1, 'INDI.OCCU._PRIV': 1, 'INDI._FSFTID': 1, 'INDI._FGRAVE': 1, 'INDI._UID': 4, 'INDI.BIRT.SOUR._VERI': 1, 'INDI.RESI.ADDR': 1, 'INDI.OBJE': 1, 'FAM.CHIL._STAT': 2, 'FAM.MARR._STAT': 1, 'FAM._NONE': 1, 'SOUR._ITALIC': 1, 'SOUR._PAREN': 1, 'SOUR.MEDI': 1, _EVENT_DEFN: 1, _PLAC_DEFN: 1 });
  // Honest limits: these flags are kept but change nothing in Recordsift.
  assert.deepEqual(extra(ig, 'INDI.OCCU._PRIV'), ['Y'], 'Legacy\'s private flag is kept but the event is not hidden by it');
  assert.deepEqual(extra(d.families[1], 'FAM._NONE'), [''], '"no children" is kept but is not reported as a stated fact');
  assert.deepEqual(extra(ig, 'INDI._TODO.DESC'), ['Find the burial record']);
  assert.deepEqual(extra(d.families[0], 'FAM.CHIL._STAT'), ['Twin', 'Twin']);
});

test('GEDCOM 7: UTF-8 names, VOID pointers, phrases, calendars and shared notes are read; newer structures are kept', () => {
  const d = load('gedcom7');
  noProblems(d);
  assert.equal(d.summary.gedcomVersion, '7.0');
  assert.deepEqual(counts(d), [4, 2, 1, 1, 10]);
  assert.deepEqual(links(d), ['I1<I2:birth@F1', 'I4<I1:adopted@F2']);
  const [f1, f2] = d.families;
  assert.deepEqual([f1.partners, f1.explicitUnknown], [['c:I2'], ['HUSB']], 'HUSB @VOID@: the file says a husband existed; no person is invented for him');
  assert.deepEqual([f2.partners, f2.explicitUnknown], [['c:I1'], ['WIFE']]);
  const s = person(d, 'I1');
  assert.deepEqual(s.names.map((n) => [n.full, n.type]), [['Саша Вербицкий', 'BIRTH'], ['Alex Verby', 'IMMIGRANT']]);
  const birt = ev(s, 'BIRT');
  assert.equal(birt.date?.label, '12 Jan 1890');
  assert.equal(birt.place?.raw, 'Одесса, Херсонская губерния, Российская империя');
  const place = d.places.find((p) => p.raw.startsWith('Одесса'))!;
  assert.deepEqual([place.lat, place.lon], [46.4825, 30.7233]);
  const immi = ev(s, 'IMMI');
  assert.deepEqual([immi.date?.kind, immi.date?.lo, immi.date?.hi, immi.date?.phrase], ['range', 1905, 1908, 'Family says "before the war"']);
  assert.match(immi.age ?? '', /16y/);
  assert.deepEqual([ev(s, 'DEAT').date?.kind, ev(s, 'DEAT').date?.hi], ['after', null]);
  const fr = ev(person(d, 'I3'), 'BIRT').date!;
  assert.deepEqual([fr.calendar, Math.floor(fr.lo!)], ['FRENCH_R', 1803]);
  const cite = birt.citations[0];
  assert.deepEqual([cite.sourceXref, cite.page, cite.quality, cite.text], ['@S1@', 'Book 3, record 17', '3', 'Synthetic transcript of a metrical book entry.']);
  assert.ok(birt.notes.some((n) => n.startsWith('Read from a synthetic microfilm')), 'SNOTE pointer resolved to the shared note text');
  assert.equal(d.sources[0].repository, 'Example regional archive');
  kept(d, { 'INDI.UID': 4, 'INDI.EXID': 1, 'INDI._FSFTID': 1, 'INDI.NAME.TRAN': 1, 'INDI.BIRT.DATE.TIME': 1, 'INDI.BIRT.SDATE': 1, 'INDI.BIRT.PLAC.TRAN': 1, 'INDI.BIRT.PLAC.LANG': 1, 'INDI.BIRT.PLAC.EXID': 1, 'INDI.BIRT.SOUR.EVEN': 1, 'INDI.NO': 1, 'FAM.NO': 1, 'INDI.ASSO': 1, 'INDI.FAMC.STAT': 1, 'INDI.CREA': 1, 'FAM.HUSB.PHRASE': 1, OBJE: 1 });
  // Honest limits: a stated non-event and an association are kept, but no view reads them.
  assert.deepEqual(extra(s, 'INDI.NO'), ['NATU']);
  assert.deepEqual(extra(s, 'INDI.ASSO'), ['@I3@']);
  assert.deepEqual(extra(s, 'INDI.NAME.TRAN'), ['Sasha /Verbitsky/'], 'the transliteration is kept but is not a searchable name');
  assert.deepEqual(extra(f1, 'FAM.HUSB.PHRASE'), ['Named only as "the tailor" in the passenger list']);
});
