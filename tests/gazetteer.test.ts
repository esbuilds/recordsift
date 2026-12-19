import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGazetteer, matchPlace } from '../src/core/gazetteer.ts';

const g = parseGazetteer(readFileSync(new URL('../web/public/gazetteer.tsv', import.meta.url), 'utf8'));
const at = (raw: string) => { const m = matchPlace(raw, g); return m?.kind === 'match' ? `${m.name}, ${m.cc}` : m?.kind ?? null; };

test('matches the town, narrowed by state and country', () => {
  assert.equal(at('Brooklyn, Kings, New York, USA'), 'Brooklyn, US');
  assert.equal(at('Springfield, Sangamon, Illinois, USA'), 'Springfield, US');
  assert.equal(at('Springfield, IL'), 'Springfield, US');
  assert.equal(at('Cork, County Cork, Ireland'), 'Cork, IE');
});

test('skips parts that are not towns and uses the next one', () => {
  assert.equal(at("St Finbarr's Church, Cork, Ireland"), 'Cork, IE');
});

test('native spellings of bigger towns', () => {
  assert.equal(at('Göteborg, Sweden'), 'Gothenburg, SE');
  assert.equal(at('Köln, Deutschland'), 'Köln, DE');
  assert.equal(at('Cologne, Germany'), 'Köln, DE');
});

test('one name in many places is left for the person to decide', () => {
  assert.equal(at('Springfield'), 'ambiguous');
  assert.equal(at('Springfield, USA'), 'ambiguous');
});

test('a country never pins a place by itself, and nonsense matches nothing', () => {
  assert.equal(at('Ireland'), null);
  assert.equal(at('Nowhere Farm, Qqqq'), null);
  assert.equal(at(''), null);
});

test('a bare name is only placed when it is a big city', () => {
  assert.equal(at("St. Mary's"), 'ambiguous'); // St Marys in Georgia, Ontario, Pennsylvania...
  assert.equal(at('Paris'), 'Paris, FR');
});
