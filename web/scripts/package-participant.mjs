// Publish only the reviewed participant tools, never the private repository.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function packageParticipant(repo, out) {
  const files = [
    'participant/README.md',
    'participant/boat.md',
    'participant/requirements.txt',
    'participant/setup.py',
    'participant/linux/install.sh',
    'participant/linux/setup-worker.sh',
    'participant/linux/runtime.py',
    'participant/linux/sciscape-worker.service',
    'participant/linux/sciscape-check.service',
    'participant/linux/sciscape-check.timer',
    'participant/linux/cloud-init.example.yaml',
  ];
  const staging = mkdtempSync(join(tmpdir(), 'sciscape-participant-'));
  try {
    mkdirSync(out, { recursive: true });
    mkdirSync(join(staging, 'participant'));
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    writeFileSync(join(staging, 'participant/REVISION'), `${revision}\n`);
    const archive = join(out, 'participant.tar.gz');
    execFileSync('tar', ['--format=ustar', '-czf', archive, '-C', repo, ...files, '-C', staging, 'participant/REVISION']);
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
    writeFileSync(join(out, 'participant.sha256'), `${digest}  participant.tar.gz\n`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
