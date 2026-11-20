import { DIGEST_RE, PAGE_PREFIX_RE, resolveArchiveInput } from '../shared/ids.ts';
import { h } from './dom.ts';

/** Keep online inputs in the URL so every lookup goes through the Worker's availability check. */
export function readerInputs(
  id: string,
  archiveValue: string,
  openFile: (file: File, expected: string | null) => void,
  fail: (message: string) => void,
): HTMLElement {
  const identifier = h('input', {
    attrs: {
      id: 'online-sha',
      name: 'sha',
      type: 'text',
      placeholder: 'Full ID or 12+ character prefix',
      spellcheck: 'false',
      autocomplete: 'off',
    },
  });
  identifier.value = id;
  const archive = h('input', {
    attrs: { id: 'online-archive', type: 'text', placeholder: 'Domain, repository, or HTTPS descriptor URL', spellcheck: 'false' },
  });
  archive.value = archiveValue;
  const archiveField = h(
    'details',
    { className: 'reader-option' },
    h('summary', { text: 'Specify an archive' }),
    h('label', { className: 'sr-only', text: 'Archive domain, repository, or descriptor URL', attrs: { for: archive.id } }),
    archive,
  );
  archiveField.open = Boolean(archiveValue);
  const online = h(
    'form',
    { className: 'online-form', attrs: { method: 'get', action: '/reader' } },
    h('label', { text: 'Publication ID', attrs: { for: identifier.id } }),
    h('div', { className: 'reader-id-row' }, identifier, h('button', { text: 'Open', attrs: { type: 'submit' } })),
    archiveField,
  );
  online.addEventListener('submit', (event) => {
    const value = identifier.value
      .trim()
      .toLowerCase()
      .replace(/^(?:sci:)?sha256:/, '');
    if (!DIGEST_RE.test(value) && !PAGE_PREFIX_RE.test(value)) {
      event.preventDefault();
      fail('Enter a publication ID or a prefix of 12–64 lowercase hexadecimal characters.');
      identifier.focus();
    } else if (archive.value.trim() && !resolveArchiveInput(archive.value)) {
      event.preventDefault();
      archiveField.open = true;
      fail('Enter an archive domain, GitHub or Hugging Face repository, or HTTPS descriptor URL.');
      archive.focus();
    } else {
      identifier.value = value;
      if (archive.value.trim()) archive.name = 'archive';
      else archive.removeAttribute('name');
    }
  });

  const file = h('input', { className: 'sr-only', attrs: { type: 'file', accept: '.zip,application/zip', id: 'local-zip' } });
  const expected = h('input', {
    attrs: { id: 'local-sha', type: 'text', placeholder: 'Full SHA-256 publication ID', spellcheck: 'false' },
  });
  if (DIGEST_RE.test(id)) {
    expected.value = id;
    expected.readOnly = true;
  }
  const open = (files: FileList | null) => {
    if (files?.length !== 1 || !files[0]) {
      fail('Choose one publication ZIP at a time.');
      return;
    }
    const selected = files[0];
    file.value = '';
    openFile(
      selected,
      expected.value
        .trim()
        .toLowerCase()
        .replace(/^sha256:/, '') || null,
    );
  };
  file.addEventListener('change', () => {
    if (file.files?.length) open(file.files);
  });
  const drop = h(
    'label',
    { className: 'reader-drop', attrs: { for: file.id } },
    file,
    h('strong', { text: 'Drop a publication ZIP here' }),
    h('span', { className: 'reader-browse', text: 'Choose a file' }),
  );
  for (const name of ['dragenter', 'dragover'] as const)
    drop.addEventListener(name, (event) => {
      event.preventDefault();
      drop.classList.add('dragging');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
  drop.addEventListener('dragleave', (event) => {
    if (!(event.relatedTarget instanceof Node && drop.contains(event.relatedTarget))) drop.classList.remove('dragging');
  });
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('dragging');
    open(event.dataTransfer?.files ?? null);
  });
  const expectedField = h(
    'details',
    { className: 'reader-option' },
    h('summary', { text: 'Expected bundle ID' }),
    h('label', { className: 'sr-only', text: 'Expected publication ID', attrs: { for: expected.id } }),
    expected,
  );
  return h(
    'div',
    { className: 'reader-open' },
    online,
    h('div', { className: 'reader-or', text: 'or' }),
    drop,
    h('p', { className: 'reader-local-note', text: 'The ZIP stays on your device. Your browser verifies its signature and files.' }),
    expectedField,
  );
}
