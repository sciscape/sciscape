import assert from 'node:assert/strict';
import { test } from 'vitest';
import { lineEnds, numericPrefix, scientificGroupLength, tableWidths } from '../../../paper/src/composition.ts';
import { manuscript } from '../../../paper/src/manuscript.ts';
import { placeCallouts } from '../../../paper/src/placement.ts';

test('a short numeric column releases its spare width to prose', () => {
  const widths = tableWidths([400, 44, 280], 350);
  assert.equal(widths[1], 44);
  assert.ok(widths[0] > widths[2] && widths[2] > widths[1]);
  assert.ok(Math.abs(widths.reduce((a, b) => a + b) - 350) < 1e-8);
});
test('a compact leading numeric column stays at the table edge even when space is spare', () => {
  for (const available of [160, 534]) {
    const widths = tableWidths([15, 54, 180, 35], available, true);
    assert.equal(widths[0], 15);
    assert.ok(Math.abs(widths.reduce((sum, w) => sum + w, 0) - available) < 1e-8);
  }
  assert.deepEqual(tableWidths([15], 534, true), [534]);
});
test('title composition avoids a one-word final line', () => {
  const words = Array.from({ length: 5 }, () => ({ width: 10, space: 1 }));
  assert.deepEqual(lineEnds(words, 43, true), [3, 5]);
});
test('long titles fill each line and adjust only a short final line', () => {
  const words = Array.from({ length: 19 }, () => ({ width: 9, space: 1 }));
  assert.deepEqual(lineEnds(words.slice(0, 7), 50, true), [5, 7]);
  assert.deepEqual(lineEnds(words.slice(0, 12), 50, true), [5, 10, 12]);
  assert.deepEqual(lineEnds(words, 50, true), [5, 10, 15, 19]);
  assert.deepEqual(lineEnds(words.slice(0, 16), 50, true), [5, 10, 14, 16]);
});
test('scientific expressions group only the measured value, callout or comparison', () => {
  for (const [input, count] of [
    ['25 mg daily', 2],
    ['Fig. 3,', 2],
    ['(p < 0.05).', 3],
    ['5 trials', 1],
    ['p values', 1],
    ['Table of contents', 1],
  ])
    assert.equal(
      scientificGroupLength(
        input.split(' ').map((text) => ({ text })),
        0,
      ),
      count,
    );
});
test('decimal anchors follow the signed integer part of each estimate', () => {
  for (const [value, prefix] of [
    ['1,479', '1,479'],
    ['−12.345', '−12'],
    ['.05', ''],
    ['5.04 (4.81-5.27)', '5'],
    ['0.1 ± 0.03', '0'],
    ['sample 1', undefined],
    ['', undefined],
  ])
    assert.equal(numericPrefix(value), prefix);
});
test('explicit callouts bring the table and captioned figure forward within a section', () => {
  const source =
    'See Table 1 and Figure 1.\n\nLater prose.\n\n**Table 1. Data**\n\n| A |\n|---|\n| 1 |\n\n![plot](f.png)\n\n**Figure 1.** Caption.';
  const result = placeCallouts(manuscript(source), ['f.png']);
  assert.deepEqual(
    result.filter((t) => t.type === 'inline').map((t) => t.content),
    ['See Table 1 and Figure 1.', '**Table 1. Data**', 'A', '1', '![plot](f.png)', '**Figure 1.** Caption.', 'Later prose.'],
  );
  const separate = source.replace('Later prose.', '## Separate section\n\nLater prose.');
  assert.deepEqual(placeCallouts(manuscript(separate), ['f.png']), manuscript(separate));
});
