import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { findResearchGaps, RULES } from '../src/core/rules.ts';

function load(body: string) {
  const db = openDb(':memory:');
  commitImport(db, parseGedcom(Buffer.from(`0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`), 't.ged', 't'), { id: 't', name: 'T', kind: 'import' });
  return db;
}
const child = (id: string, name: string, birth?: string, death?: string, deathTag = 'DEAT') =>
  `0 @${id}@ INDI\n1 NAME ${name} /Test/\n1 FAMC @F1@\n${birth ? `1 BIRT\n2 DATE ${birth}\n` : ''}${death ? `1 ${deathTag}\n2 DATE ${death}\n` : ''}`;
const family = (...kids: string[]) => `0 @P@ INDI\n1 NAME Parent /Test/\n1 FAMS @F1@\n0 @F1@ FAM\n1 HUSB @P@\n${kids.map((k) => `1 CHIL @${k}@\n`).join('')}`;
const reused = (db: ReturnType<typeof load>, opts: { rootId?: string } = {}) =>
  findResearchGaps(db, { datasetId: 't', rules: ['reused_given_name'], ...opts });

test('reused_given_name: flagged when both lifespans could overlap', () => {
  const db = load(child('A', 'Johann', '1800', '1870') + child('B', 'Johann', '1805', '1880') + child('C', 'Maria', '1802') + family('A', 'B', 'C'));
  const r = reused(db);
  assert.equal(r.total, 1, 'one finding per pair, not one per child');
  const f = r.findings[0];
  assert.deepEqual(f.personIds, ['t:A', 't:B']);
  assert.equal(f.category, 'needs review');
  assert.match(f.explanation, /given name "Johann"/);
  assert.match(f.explanation, /allow both to have been alive at the same time/);
  assert.match(f.explanation, /often a later child named after one who died, and sometimes the same person entered twice/);
  assert.doesNotMatch(f.explanation, /\b(wrong|error|incorrect|duplicate person)\b/i);
  // facts carry what the UI needs to show the dates involved
  assert.equal(f.factIds.length, 4);
  assert.deepEqual(f.factIds.map((id) => r.facts[id].date?.label), ['1800', '1870', '1805', '1880']);
  assert.equal(r.facts[f.factIds[0]].label, 'Birth');
});

test('reused_given_name: not flagged when the earlier child certainly died first', () => {
  assert.equal(reused(load(child('A', 'Johann', '1800', '1801') + child('B', 'Johann', '1803') + family('A', 'B'))).total, 0);
  assert.equal(reused(load(child('A', 'Johann', '1803') + child('B', 'Johann', '1800', '1801') + family('A', 'B'))).total, 0, 'order in the file does not matter');
  assert.equal(reused(load(child('A', 'Johann', '1800', '3 MAR 1801', 'BURI') + child('B', 'Johann', '1803') + family('A', 'B'))).total, 0, 'a burial date also settles it');
  assert.equal(reused(load(child('A', 'Johann', '1800') + child('B', 'Johanna', '1803') + family('A', 'B'))).total, 0, 'different given names');
  assert.equal(reused(load(child('A', 'Johann Georg', '1800') + child('B', 'Johann Peter', '1803') + family('A', 'B'))).total, 0, 'a shared first name only is common practice and is not flagged');
});

test('reused_given_name: uncertain or missing dates are never treated as proof', () => {
  // death "about 1802" could be as late as 1812, after the 1803 birth
  const approx = reused(load(child('A', 'Johann', '1800', 'ABT 1802') + child('B', 'Johann', '1803') + family('A', 'B')));
  assert.equal(approx.total, 1);
  // same year at year precision: the death could come after the birth
  assert.equal(reused(load(child('A', 'Johann', '1800', '1803') + child('B', 'Johann', '1803') + family('A', 'B'))).total, 1);
  const missing = reused(load(child('A', 'Jöhann', '1800') + child('B', 'JOHANN') + family('A', 'B')));
  assert.equal(missing.total, 1, 'accents and case are folded when comparing names');
  assert.match(missing.findings[0].explanation, /Not enough dates are recorded/);
  assert.match(missing.findings[0].explanation, /birth not recorded, death not recorded/);
});

test('reused_given_name: found from a child, a parent, or the whole dataset, once each', () => {
  const db = load(child('A', 'Johann', '1800') + child('B', 'Johann', '1805') + family('A', 'B'));
  assert.equal(reused(db, { rootId: 't:A' }).total, 1);
  assert.equal(reused(db, { rootId: 't:P' }).total, 1);
  assert.equal(reused(db).total, 1);
});

const chrono = (events: string) => findResearchGaps(load(`0 @A@ INDI\n1 NAME Test /Person/\n${events}`), { datasetId: 't', rules: ['chronology'] });

test('chronology: an event more than a year after burial is flagged when no death date covers it', () => {
  const r = chrono('1 BURI\n2 DATE 4 MAY 1850\n2 PLAC Old Churchyard\n1 CENS\n2 DATE 1861\n');
  assert.equal(r.total, 1);
  assert.equal(r.findings[0].rule, 'chronology');
  assert.match(r.findings[0].explanation, /^Census \(1861\) appears to be more than a year after Burial \(4 May 1850\)\.$/);
  const facts = r.findings[0].factIds.map((id) => r.facts[id]);
  assert.deepEqual(facts.map((f) => [f.label, f.place]), [['Census', null], ['Burial', 'Old Churchyard']]);
});

test('chronology: event after burial is reported once, and not for posthumous or uncertain cases', () => {
  const both = chrono('1 DEAT\n2 DATE 1 MAY 1850\n1 BURI\n2 DATE 4 MAY 1850\n1 CENS\n2 DATE 1861\n');
  assert.equal(both.total, 1, 'the death rule already covers it');
  assert.match(both.findings[0].explanation, /after Death/);
  assert.equal(chrono('1 BURI\n2 DATE 1850\n1 PROB\n2 DATE 1853\n').total, 0, 'probate after burial is expected');
  assert.equal(chrono('1 BURI\n2 DATE 1850\n1 RESI\n2 DATE 1851\n').total, 0, 'within a year at year precision');
  assert.equal(chrono('1 BURI\n2 DATE ABT 1850\n1 RESI\n2 DATE 1858\n').total, 0, 'approximate burial is widened');
  assert.equal(chrono('1 BURI\n2 DATE BEF 1850\n1 RESI\n2 DATE AFT 1840\n').total, 0);
  assert.equal(chrono('1 CREM\n2 DATE 1950\n1 OCCU Baker\n2 DATE 1960\n').total, 1, 'cremation counts as burial');
});

const parentAge = (parentBirth: string, childBirth: string, sex = 'F') => findResearchGaps(load(
  `0 @M@ INDI\n1 NAME Mary /Test/\n1 SEX ${sex}\n1 BIRT\n2 DATE ${parentBirth}\n1 FAMS @F1@\n` +
  `0 @C@ INDI\n1 NAME Frieda /Test/\n1 BIRT\n2 DATE ${childBirth}\n1 FAMC @F1@\n` +
  `0 @F1@ FAM\n1 WIFE @M@\n1 CHIL @C@\n`), { datasetId: 't', rules: ['parent_child_dates'] });

test('parent_child_dates: an approximate date that is implausible at its written value is flagged as doubtful', () => {
  const young = parentAge('ABT 1880', '1885');
  assert.equal(young.total, 1, 'mother "about 1880" with a child in 1885');
  assert.equal(young.findings[0].severity, 'info');
  assert.match(young.findings[0].explanation, /younger than 12 .* if the approximate date is close/);
  const old = parentAge('ABT 1830', '1890');
  assert.equal(old.total, 1, 'mother "about 1830" with a child in 1890');
  assert.equal(old.findings[0].severity, 'info');
  assert.match(old.findings[0].explanation, /older than 55 .* if the approximate date is close/);
  assert.equal(parentAge('ABT 1880', '1895').total, 0, 'about 15 is plausible');
  const exact = parentAge('1875', '1885');
  assert.equal(exact.findings[0].severity, 'review', 'exact dates keep the firm finding');
  assert.doesNotMatch(exact.findings[0].explanation, /approximate/);
});

test('rule list: descriptions exist for every rule and stay cautious', () => {
  assert.deepEqual(Object.keys(RULES), ['chronology', 'parent_child_dates', 'missing_citation', 'conflicting_values', 'reused_given_name', 'import_problem']);
  assert.match(RULES.chronology, /death or burial/);
  assert.match(RULES.reused_given_name, /could overlap/);
  const db = load(child('A', 'Johann', '1800') + child('B', 'Johann', '1805') + family('A', 'B'));
  const all = findResearchGaps(db, { datasetId: 't' });
  assert.deepEqual(all.rulesApplied.map((r) => r.id), Object.keys(RULES));
  assert.equal(all.countsByRule.reused_given_name, 1);
});
