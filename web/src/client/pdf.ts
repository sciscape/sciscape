import { shortenPublicationUrl } from './copy-link.ts';

// Keep the shareable catalog URL in the address bar while the native viewer displays a local blob.
async function openPdf(): Promise<void> {
  const status = document.querySelector<HTMLElement>('[role=status]');
  const frame = document.querySelector('iframe');
  const download = document.querySelector<HTMLAnchorElement>('#paper-download');
  const input = document.body.dataset.paper;
  if (!status || !frame || !download || !input) return;
  const paper = JSON.parse(input);
  void shortenPublicationUrl(paper.id, 'pdf');
  const workerUrl = new URL('/paper-worker.js', location.origin);
  workerUrl.search = new URL(import.meta.url).search;
  const worker = new Worker(workerUrl, { type: 'module' });
  const fail = (detail: string) => {
    worker.terminate();
    status.textContent = detail;
  };
  worker.onerror = () => fail('Could not prepare the PDF. Reload to try again.');
  worker.onmessage = ({ data }) => {
    if (data.error) return fail(data.error);
    if (data.status) {
      status.textContent = data.status;
      return;
    }
    worker.terminate();
    const url = URL.createObjectURL(new Blob([data.bytes], { type: 'application/pdf' }));
    if (navigator.pdfViewerEnabled === false) {
      download.href = url;
      download.download = `${paper.id}.pdf`;
      download.hidden = false;
      status.textContent = 'Your PDF is ready.';
    } else {
      frame.src = `${url}#view=FitH`;
      frame.hidden = false;
      status.parentElement?.setAttribute('hidden', '');
    }
  };
  worker.postMessage(paper);
}
void openPdf();
