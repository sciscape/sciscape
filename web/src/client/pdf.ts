import { shortenPublicationUrl } from './copy-link.ts';

async function openPdf(): Promise<void> {
  const status = document.querySelector<HTMLElement>('[role=status]');
  const frame = document.querySelector('iframe');
  const download = document.querySelector<HTMLAnchorElement>('#paper-download');
  const input = document.body.dataset.paper;
  const viewport = document.getElementById('paper-viewport');
  if (!status || !frame || !download || !input || !viewport) return;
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
  worker.onmessage = async ({ data }) => {
    if (data.error) return fail(data.error);
    if (data.status) {
      status.textContent = data.status;
      return;
    }
    worker.terminate();
    // PDF.js transfers the byte buffer to its worker. Keep a download available if display fails.
    const pdf = new Blob([data.bytes], { type: 'application/pdf' });
    const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isSafari = /Version\/\S+.* Safari\//.test(navigator.userAgent);
    const url = URL.createObjectURL(pdf);
    download.href = url;
    download.download = `${paper.id}.pdf`;
    download.hidden = false;
    if (isSafari || (isIOS && !navigator.userAgent.includes('CriOS/'))) {
      status.textContent = 'Opening the PDF…';
      try {
        const { showPaperPages } = await import('./paper-pages.ts');
        await showPaperPages(data.bytes, viewport);
        status.hidden = true;
      } catch (error) {
        console.error('PDF viewer failed', error);
        status.textContent = 'Could not display this PDF.';
      }
      return;
    }

    if (isIOS) {
      location.replace(url);
    } else if (navigator.pdfViewerEnabled === false) {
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
