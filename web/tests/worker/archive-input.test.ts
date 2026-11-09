import { describe, expect, it } from 'vitest';
import { parseReaderParams } from '../../src/routes/reader.ts';
import { readerPath, resolveArchiveInput } from '../../src/shared/ids.ts';

const domain = 'https://archive.example.org/.well-known/sci/archive.json';
const github = 'https://raw.githubusercontent.com/lab/research/main/sci/archive.json';
const hf = 'https://huggingface.co/datasets/lab/research/resolve/main/sci/archive.json';

describe('archive input discovery', () => {
  it.each([
    ['archive.example.org', domain],
    ['archive.example.org/', domain],
    ['https://archive.example.org', domain],
    [' https://archive.example.org/ ', domain],
    [domain, domain],
    ['https://example.org/custom.json?version=2#descriptor', 'https://example.org/custom.json?version=2#descriptor'],
    ['example.org/custom.json', 'https://example.org/custom.json'],
    ['github.com/lab/research', github],
    ['https://github.com/lab/research/', github],
    ['https://github.com/lab/research.git', github],
    ['git@github.com:lab/research.git', github],
    ['ssh://git@github.com/lab/research.git', github],
    [github, github],
    ['huggingface.co/datasets/lab/research', hf],
    ['https://huggingface.co/datasets/lab/research/', hf],
    ['hf.co/datasets/lab/research.git', hf],
    ['git@hf.co:datasets/lab/research', hf],
    ['ssh://git@hf.co/datasets/lab/research', hf],
    [hf, hf],
    ['https://huggingface.co/lab/model', 'https://huggingface.co/lab/model/resolve/main/sci/archive.json'],
    ['https://huggingface.co/spaces/lab/demo', 'https://huggingface.co/spaces/lab/demo/resolve/main/sci/archive.json'],
  ])('resolves %s', (input, expected) => {
    expect(resolveArchiveInput(input)).toBe(expected);
    const sha = 'a'.repeat(64);
    expect(parseReaderParams(new URL(readerPath(sha, [input]), 'https://sciscape.io').searchParams)).toEqual({
      sha,
      archives: [expected],
    });
  });

  it.each([
    '',
    'not a url',
    '/relative/archive.json',
    '//example.org',
    'http://example.org',
    'javascript:alert(1)',
    'ftp://example.org',
    'https://user:pw@example.org/archive.json',
    'example.org@evil.test',
    'https://exa\nmple.org',
    'https://example.org/\\evil',
    'ssh://git@example.org/repo',
    `https://example.org/${'x'.repeat(2048)}`,
  ])('rejects invalid input %s', (input) => {
    expect(resolveArchiveInput(input)).toBeNull();
  });
});
