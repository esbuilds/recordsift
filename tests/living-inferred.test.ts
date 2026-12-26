// Not living, inferred from a person's own dated events when no birth is dated. Every person here is invented.
// Each case is one GEDCOM record (plus relatives where they matter), checked through every place that asks the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { getPerson, livingAmong, refs, searchPeople } from '../src/core/service.ts';
import { checkup, researchLog } from '../src/core/checkup.ts';
import { livingIndex } from '../src/mcp/living.ts';
import { buildServer } from '../src/mcp/server.ts';
import { LIVING_NAME, lifeIndex, makeMask } from '../web/src/mask.ts';
import { personFacts } from '../web/src/share/facts.ts';
import { peopleCsv } from '../web/src/share/csv.ts';

const now = new Date(Date.UTC(2026, 11, 26));
const ev = (tag: string, date?: string) => `1 ${tag}\n${date === undefined ? '2 PLAC Fernhollow' : `2 DATE ${date}`}\n`;
interface Case { own?: string; family?: string; partner?: string; child?: string; parent?: string }
/** I1 is the person asked about. I2 is a partner, I3 a child, I4 a parent; each has only the events given. */
function tree(c: Case) {
  const text = `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Quill /Marrowby/\n${c.own ?? ''}1 FAMS @F1@\n1 FAMC @F2@\n`
    + `0 @I2@ INDI\n1 NAME Tamsin /Oakenfold/\n${c.partner ?? ''}1 FAMS @F1@\n0 @I3@ INDI\n1 NAME Perrin /Marrowby/\n${c.child ?? ''}1 FAMC @F1@\n`
    + `0 @I4@ INDI\n1 NAME Aldous /Marrowby/\n${c.parent ?? ''}1 FAMS @F2@\n0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n${c.family ?? ''}0 @F2@ FAM\n1 HUSB @I4@\n1 CHIL @I1@\n0 TRLR\n`;
  const db = openDb(':memory:');
  commitImport(db, parseGedcom(Buffer.from(text), 'invented.ged', 't'), { id: 't', name: 'Invented', kind: 'import' });
  return db;
}

const NOT_LIVING: Record<string, Case> = {
  'married in 1850, nothing else dated': { family: ev('MARR', '1850') },
  'married about 1850': { family: ev('MARR', 'ABT 1850') },
  'married before 1850': { family: ev('MARR', 'BEF 1850') },
  'baptised in 1840, birth has a place and no date': { own: ev('BIRT') + ev('BAPM', '4 MAY 1840') },
  'birth date written as unknown, in a census of 1860': { own: ev('BIRT', 'UNKNOWN') + ev('CENS', '1860') },
  'emigrated between 1870 and 1875': { own: ev('EMIG', 'BET 1870 AND 1875') },
  'worked from 1840 to 1870': { own: ev('OCCU', 'FROM 1840 TO 1870') },
  'an undated event beside a dated one': { own: ev('RESI') + ev('CENS', '1851') },
  'born 1850, with a second birth that has only a place': { own: ev('BIRT', '1850') + ev('BIRT') },
  'born 1850, married 1875, in a census of 1930': { own: ev('BIRT', '1850') + ev('CENS', '1930'), family: ev('MARR', '1875') },
  'born 1850, in a census 110 years later': { own: ev('BIRT', '1850') + ev('CENS', '1960') },
  'family all long ago': { family: ev('MARR', '1850'), partner: ev('BIRT', '1828'), child: ev('BIRT', '1852'), parent: ev('BIRT', '1801') },
  'married in 1928: at 12 or older, so born at least 110 years ago': { family: ev('MARR', '1928') },
  'married young for a parent born in 1830': { family: ev('MARR', '1850'), parent: ev('BIRT', '1830') },
};
const WITHHELD: Record<string, Case> = {
  'nothing dated at all': {},
  'only an undated marriage': { family: ev('MARR') },
  'married in 1950': { family: ev('MARR', '1950') },
  'married in 1929: could be under 110': { family: ev('MARR', '1929') },
  'census in 1917': { own: ev('CENS', '1917') },
  'approximate date that could be recent enough': { own: ev('CENS', 'ABT 1910') },
  'range reaching into living memory': { own: ev('RESI', 'BET 1850 AND 1950') },
  'open-ended: after 1850': { family: ev('MARR', 'AFT 1850') },
  'open-ended: from 1850': { own: ev('RESI', 'FROM 1850') },
  'date that could not be read': { family: ev('MARR', '1850?') },
  'shortened year: 12 MAY 50 may be 1950': { family: ev('MARR', '12 MAY 50') },
  'one old event, one unreadable': { family: ev('MARR', '1850'), own: ev('CENS', '(the year after the flood)') },
  'conflict: married 1850, living somewhere in 1995': { family: ev('MARR', '1850'), own: ev('RESI', '1995') },
  'conflict: two marriage dates a century apart': { family: ev('MARR', '1850') + ev('MARR', '1950') },
  'conflict: a free-form event in 1980': { family: ev('MARR', '1850'), own: ev('EVEN', '1980') },
  'conflict: recorded birth is recent': { family: ev('MARR', '1850'), own: ev('BIRT', '1952') },
  'conflict: one of two births is recent': { own: ev('BIRT', '1850') + ev('BIRT', '1950') },
  'conflict: born 1850, living somewhere in 1995': { own: ev('BIRT', '1850') + ev('RESI', '1995') },
  'conflict: born 1850, married 1975': { own: ev('BIRT', '1850'), family: ev('MARR', '1975') },
  'conflict: born 1850, an event certainly over 110 years later': { own: ev('BIRT', '1850') + ev('CENS', '1962') },
  'birth recorded but open-ended': { family: ev('MARR', '1850'), own: ev('BIRT', 'AFT 1830') },
  'birth recorded but unreadable': { family: ev('MARR', '1850'), own: ev('BIRT', '18__') },
  'birth in a shortened year': { own: ev('BIRT', '12 MAY 50') },
  'conflict: child born 1955, so 1850 is probably 1950': { family: ev('MARR', '1850'), child: ev('BIRT', '1955') },
  'conflict: partner born 1930': { family: ev('MARR', '1850'), partner: ev('BIRT', '1930') },
  'conflict: parent born 1905': { family: ev('MARR', '1850'), parent: ev('BIRT', '1905') },
  'conflict: parent born 1925': { family: ev('MARR', '1850'), parent: ev('BIRT', '1925') },
  'an old will may be somebody else\'s': { own: ev('WILL', '1850') },
  'an old free-form fact may be about the family': { own: ev('FACT', '1850') },
};

for (const [expected, cases] of [[false, NOT_LIVING], [true, WITHHELD]] as const) for (const [name, c] of Object.entries(cases)) {
  test(`${expected ? 'withheld' : 'not living'}: ${name}`, () => {
    const db = tree(c);
    assert.equal(livingAmong(db, ['t:I1'], now).has('t:I1'), expected, 'shared rule');
    assert.equal(livingIndex(db, 't', now).people.has('t:I1'), expected, 'MCP filter');
    assert.equal(refs(db, ['t:I1']).get('t:I1')!.possiblyLiving, expected, 'reference sent to the app');
    const found = searchPeople(db, { datasetId: 't', query: 'Quill' }).results[0].person;
    assert.equal(found.possiblyLiving, expected, 'search result');
    const facts = personFacts(getPerson(db, 't:I1'));
    for (const [what, subject] of [['reference', found], ['full record', facts]] as const) {
      assert.equal(makeMask('living', lifeIndex([subject])).name(facts), expected ? LIVING_NAME : 'Quill Marrowby', `mask from the ${what}`);
    }
    db.close();
  });
}

test('a person whose own marriage is old does not vouch for a partner or child with no dates', () => {
  const db = tree({ family: ev('MARR', '1850'), own: ev('CENS', '1851') });
  // The marriage is the partner's own event too. The child took part in nothing dated, so stays withheld.
  assert.deepEqual([...livingAmong(db, ['t:I1', 't:I2', 't:I3', 't:I4'], now)].sort(), ['t:I3', 't:I4']);
});

test('CSV and the research to-do name an inferred person and still leave out a withheld one', () => {
  const old = tree({ family: ev('MARR', '1850'), own: ev('CENS', '1870') + ev('CENS', '1880') });
  const people = [...refs(old, ['t:I1', 't:I3']).values()];
  const csv = peopleCsv(people.map((p) => ({ ...p, generation: 0 })), makeMask('living', lifeIndex(people)));
  assert.match(csv, /Quill Marrowby/);
  assert.doesNotMatch(csv, /Perrin/);
  const conflict = (own: string) => { const db = tree({ own }); checkup(db, { datasetId: 't' }); return researchLog(db, { datasetId: 't', now }); };
  assert.equal(conflict(ev('BIRT', '1840') + ev('BIRT', '1843')).meta.excludedLiving, 0);
  assert.equal(conflict(ev('BIRT', '1840') + ev('BIRT', '1943')).rows.length, 0, 'a recent second birth keeps the finding out');
});

test('MCP: an inferred person is answered, a conflicting one is refused', async () => {
  const ask = async (c: Case) => {
    const db = tree(c);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'recordsift-test', version: '0.0.0' });
    await Promise.all([buildServer({ tree: { get: async () => ({ db }), staleNote: () => null, source: () => ({}) } as never, includeLiving: false }).connect(a), client.connect(b)]);
    const r = await client.callTool({ name: 'get_person', arguments: { person_id: 't:I1' } });
    await client.close();
    return { isError: !!r.isError, text: (r.content as { text: string }[])[0].text };
  };
  const old = await ask({ family: ev('MARR', '1850') });
  assert.equal(old.isError, false);
  assert.match(old.text, /Quill Marrowby/);
  assert.doesNotMatch(old.text, /Perrin/, 'the undated child is still withheld');
  const torn = await ask({ family: ev('MARR', '1850'), child: ev('BIRT', '1955') });
  assert.equal(torn.isError, true);
  assert.doesNotMatch(torn.text, /Quill|Perrin/);
});
