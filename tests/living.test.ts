import { test } from 'node:test';
import assert from 'node:assert/strict';
import { possiblyLiving } from '../src/shared/living.ts';
import { parseDate } from '../src/core/dates.ts';

const now = new Date(Date.UTC(2026, 11, 9));
const p = (birth: string | null, deathRecorded = false) => possiblyLiving({ events: [{ tag: 'BIRT', date: birth ? parseDate(birth) : null }, ...(deathRecorded ? [{ tag: 'DEAT', date: null }] : [])] }, now);

test('possibly living: 110-year rule, uncertain births err towards living', () => {
  assert.equal(p('1950'), true);
  assert.equal(p('1900'), false);
  assert.equal(p('1950', true), false, 'any recorded death means not living');
  assert.equal(p(null), true, 'unknown birth and no death is treated as possibly living');
  assert.equal(p('BET 1900 AND 1920'), true, 'uses the latest possible birth');
  assert.equal(p('AFT 1890'), true, 'open-ended after has no upper bound, so the person could be recent');
  assert.equal(p('(sometime long ago)'), true, 'an unparsed date gives no bound');
  assert.equal(p('BEF 1880'), false);
  assert.equal(p('ABT 1915'), true);
});
