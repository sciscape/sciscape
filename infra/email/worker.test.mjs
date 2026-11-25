import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import worker from './worker.mjs';

test('waits for the second inbox even if the first forward fails', async () => {
  const delivered = [];
  const message = {
    async forward(address) {
      if (address === 'one@example.com') throw new Error('Unavailable');
      await setImmediate();
      delivered.push(address);
    },
  };

  await assert.rejects(worker.email(message, {
    CONTACT_RECIPIENTS: 'one@example.com, two@example.com,two@example.com',
  }), /forwarding failed/);
  assert.deepEqual(delivered, ['two@example.com']);
});

test('forwards one copy to each configured inbox', async () => {
  const delivered = [];
  await worker.email({ forward: async (address) => delivered.push(address) }, {
    CONTACT_RECIPIENTS: 'one@example.com,two@example.com',
  });
  assert.deepEqual(delivered, ['one@example.com', 'two@example.com']);
});
