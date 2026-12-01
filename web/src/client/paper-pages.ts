import { GlobalWorkerOptions, getDocument, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';

/** Display the verified PDF bytes in this document so Safari can scroll and pinch the pages. */
export async function showPaperPages(bytes: Uint8Array<ArrayBuffer>, viewport: HTMLElement): Promise<void> {
  const assets = `/assets/pdfjs-${version}/`;
  GlobalWorkerOptions.workerSrc = `${assets}worker.js`;
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = `${assets}viewer.css`;
  const styled = new Promise<void>((resolve, reject) => {
    css.onload = () => resolve();
    css.onerror = () => reject(new Error('Could not load the viewer stylesheet'));
  });
  document.head.append(css);
  const loading = getDocument({ data: bytes, useWasm: false });
  const container = document.createElement('div');
  container.className = 'paper-pages';
  const pages = document.createElement('div');
  pages.className = 'pdfViewer';
  container.append(pages);
  viewport.append(container);
  try {
    const [pdf] = await Promise.all([loading.promise, styled]);
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus });
    const viewer = new PDFViewer({
      container,
      viewer: pages,
      eventBus,
      linkService,
      removePageBorders: true,
      imageResourcesPath: `${assets}images/`,
    });
    linkService.setViewer(viewer);
    linkService.setDocument(pdf);
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = 'page-width';
    });
    await new Promise<void>((resolve, reject) => {
      eventBus.on('pagerendered', ({ error }: { error?: Error }) => (error ? reject(error) : resolve()), { once: true });
      viewer.setDocument(pdf);
      // Initialization can fail before PDF.js dispatches a page-render event.
      viewer.pagesPromise.catch(reject);
    });
    let width = container.clientWidth;
    new ResizeObserver(() => {
      if (width === container.clientWidth) return;
      width = container.clientWidth;
      viewer.currentScaleValue = 'page-width';
    }).observe(container);
  } catch (error) {
    container.remove();
    await loading.destroy();
    throw error;
  }
}
