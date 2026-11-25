import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { packageParticipant } from '../../scripts/package-participant.mjs';

it('exports only participant sources and a source revision with a matching download digest', () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const out = mkdtempSync(join(tmpdir(), 'participant-package-test-'));
  try {
    packageParticipant(repo, out);
    const archive = join(out, 'participant.tar.gz');
    const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n');
    expect(entries.sort()).toEqual(
      [
        'participant/README.md',
        'participant/boat.md',
        'participant/REVISION',
        'participant/linux/cloud-init.example.yaml',
        'participant/linux/install.sh',
        'participant/linux/setup-worker.sh',
        'participant/linux/runtime.py',
        'participant/linux/sciscape-check.service',
        'participant/linux/sciscape-check.timer',
        'participant/linux/sciscape-worker.service',
        'participant/requirements.txt',
        'participant/setup.py',
      ].sort(),
    );
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
    expect(readFileSync(join(out, 'participant.sha256'), 'utf8')).toBe(`${digest}  participant.tar.gz\n`);
    const revision = execFileSync('tar', ['-xOzf', archive, 'participant/REVISION'], { encoding: 'utf8' });
    expect(revision.trim()).toMatch(/^[0-9a-f]{40}$/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
