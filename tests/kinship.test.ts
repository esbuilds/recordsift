import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kinshipTerm } from '../src/core/service.ts';

// [generations from A to common ancestor, from B, half?, expected term for B as seen from A]
const CASES: [number, number, boolean, string][] = [
  [0, 0, false, 'same person'],
  [1, 0, false, 'parent'],
  [2, 0, false, 'grandparent'],
  [3, 0, false, 'great-grandparent'],
  [4, 0, false, '2x great-grandparent'],
  [0, 1, false, 'child'],
  [0, 2, false, 'grandchild'],
  [0, 3, false, 'great-grandchild'],
  [0, 5, false, '3x great-grandchild'],
  [1, 1, false, 'sibling'],
  [1, 1, true, 'half-sibling'],
  [2, 1, false, 'aunt or uncle'],
  [3, 1, false, 'grand-aunt or grand-uncle'],
  [4, 1, false, 'great-grand-aunt or great-grand-uncle'],
  [1, 2, false, 'niece or nephew'],
  [1, 3, false, 'grand-niece or grand-nephew'],
  [1, 4, true, 'half-great-grand-niece or great-grand-nephew'],
  [2, 2, false, 'first cousin'],
  [2, 2, true, 'half-first cousin'],
  [3, 3, false, 'second cousin'],
  [4, 4, false, 'third cousin'],
  [2, 3, false, 'first cousin once removed'],
  [3, 2, false, 'first cousin once removed'],
  [2, 4, false, 'first cousin twice removed'],
  [3, 5, false, 'second cousin twice removed'],
  [5, 2, false, 'first cousin 3 times removed'],
  [12, 12, false, '11th cousin'],
];

for (const [a, b, half, term] of CASES) {
  test(`kinshipTerm(${a}, ${b}${half ? ', half' : ''}) = ${term}`, () => assert.equal(kinshipTerm(a, b, half), term));
}

test('cousin terms are symmetric in degree, removal matches generation gap', () => {
  for (let a = 2; a < 9; a++) for (let b = 2; b < 9; b++) {
    assert.equal(kinshipTerm(a, b), kinshipTerm(b, a));
    if (a !== b) assert.match(kinshipTerm(a, b), new RegExp(`${['once', 'twice'][Math.abs(a - b) - 1] ?? `${Math.abs(a - b)} times`} removed$`));
  }
});
