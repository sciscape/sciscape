import assert from 'node:assert/strict';
import { test } from 'vitest';
import { flowColumns } from '../../../paper/src/columns.ts';

function place(paragraphs, top = 0, bottom = 10) {
  let page = 1;
  const placed = [];
  const lines = paragraphs.flatMap((length, paragraph) =>
    Array.from({ length }, (_, line) => ({
      height: 12,
      startsBlock: line === 0,
      paint(column) {
        placed.push({ page, column, paragraph, line });
      },
    })),
  );
  flowColumns(lines, 0, 1, top * 12, bottom * 12, 0, () => {
    page++;
    return 0;
  });
  return placed;
}
test('one remaining line below a table cannot start a continuing paragraph', () => {
  const placed = place([21], 9);
  assert.equal(placed[0].page, 2);
  assert.deepEqual(
    placed.map((p) => p.line),
    Array.from({ length: 21 }, (_, i) => i),
  );
});
test('a three-line paragraph stays together and five lines balance three and two', () => {
  assert.deepEqual(
    place([3]).map((p) => p.column),
    [0, 0, 0],
  );
  const columns = place([5]).map((p) => p.column);
  assert.ok([2, 3].includes(columns.filter((c) => c === 0).length));
});
test('multi-page prose keeps at least two lines of a split paragraph in each column', () => {
  for (let first = 4; first < 28; first++) {
    const lengths = [first, 3, 8, 29];
    const placed = place(lengths, 2, 9);
    const fragments = new Map();
    for (const { page, column, paragraph } of placed) {
      const key = [page, column, paragraph].join('/');
      fragments.set(key, (fragments.get(key) ?? 0) + 1);
    }
    assert.ok([...fragments.values()].every((n) => n >= 2));
    assert.equal(
      placed.length,
      lengths.reduce((a, b) => a + b),
    );
  }
});
