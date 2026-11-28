import { placeCallouts } from './placement.js';
import { pngPointScale } from './figure.js';
import { lineEnds, numericPrefix, scientificGroupLength, tableWidths } from './composition.js';
import { flowColumns, type ColumnLine } from './columns.js';
import { PaperPDF, embedMetadata } from './metadata.js';
import drawSvg from 'svg-to-pdfkit';
import mono from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff';
import monoSemibold from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff';
import regular from '@fontsource/source-serif-4/files/source-serif-4-latin-400-normal.woff';
import italic from '@fontsource/source-serif-4/files/source-serif-4-latin-400-italic.woff';
import semibold from '@fontsource/source-serif-4/files/source-serif-4-latin-600-normal.woff';
import sans from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff';
import sansBold from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff';
import { design } from './styles.js';
import { equationLayout } from './equations.js';
import { manuscript, metadataSpans, readSpans, type Span } from './manuscript.js';

/** Structural subset of @sci/core's VerifiedBundle. Retain the display PNGs during verification. */
export interface VerifiedPaper {
  readonly manifest: {
    readonly digest: string;
    readonly bytes?: Uint8Array;
    readonly publicKey: { readonly x: string };
  };
  readonly metadata: {
    readonly title: string;
    readonly abstract: string;
    readonly keywords?: readonly string[];
    readonly display?: readonly {
      readonly path: string;
      readonly caption?: string;
    }[];
    readonly citations?: readonly {
      readonly target: string;
      readonly relations?: readonly string[];
      readonly reason?: string;
    }[];
  };
  readonly signature?: Uint8Array;
  readonly readme: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

type PaperAccount = {
  readonly name?: string;
  readonly status: 'current' | 'at-admission';
} & ({ readonly domain: string } | { readonly type: 'github' | 'huggingface'; readonly id: string });

type AccountIcons = Readonly<Partial<Record<'domain' | 'github' | 'huggingface', string>>>;

/** Optional catalog snapshot supplied by the caller, independently of the signed bundle. */
export interface PaperContext {
  readonly digest: string;
  readonly signerKey: string;
  readonly accounts?: readonly PaperAccount[];
  readonly revoked?: boolean;
  /** Earliest trusted timestamp for the publication signature, in ISO UTC. */
  readonly provenAt?: string;
  /** Explicit bibliographic authors, in credited order. */
  readonly authors?: readonly string[];
  /** Explicit publication date (YYYY-MM-DD). */
  readonly publicationDate?: string;
  readonly citationTitles?: Readonly<Record<string, string>>;
}

type Piece = {
  width: number;
  ascent: number;
  descent: number;
  paint(x: number, baseline: number): void;
};

type LayoutSpan = Span & { prefix?: Pick<Piece, 'width' | 'paint'> };

/** Render an already verified SCI publication entirely in memory. */
export async function renderPaper(paper: VerifiedPaper, context?: PaperContext, accountIcons?: AccountIcons): Promise<Uint8Array> {
  const digest = paper.manifest.digest;
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Expected a full SCI publication digest');
  if (context !== undefined && (context?.digest !== digest || context.signerKey !== paper.manifest.publicKey.x))
    throw new Error('PDF context does not match the publication and signing key');
  const provenAt = context?.provenAt;
  if (provenAt && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(provenAt) || !Number.isFinite(Date.parse(provenAt))))
    throw new Error('Expected a UTC timestamp in PDF context');
  const proofTime = provenAt
    ? 'by ' +
      new Intl.DateTimeFormat('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(provenAt)) +
      ', ' +
      provenAt.slice(11, 16) +
      ' UTC'
    : '';
  const url = 'https://sciscape.io/p/' + digest;
  const doc = new PaperPDF({
    pdfVersion: '1.7',
    size: [...design.trim],
    margin: 0,
    autoFirstPage: false,
    // @ts-expect-error PDFKit accepts embedded fonts here; its declarations only allow names.
    font: regular.buffer,
    info: {
      Title: paper.metadata.title,
      Subject: paper.metadata.abstract,
      ...(paper.metadata.keywords?.length ? { Keywords: paper.metadata.keywords.join(', ') } : {}),
      Creator: 'SciScape paper renderer',
      CreationDate: new Date(0),
    },
  });
  embedMetadata(doc, paper, url, context);
  doc.registerFont('mono', mono.buffer);
  doc.registerFont('monoSemibold', monoSemibold.buffer);
  doc.registerFont('body', regular.buffer);
  doc.registerFont('italic', italic.buffer);
  doc.registerFont('bold', semibold.buffer);
  doc.registerFont('sans', sans.buffer);
  doc.registerFont('sansBold', sansBold.buffer);
  const chunks: Uint8Array[] = [];
  doc.on('data', (chunk: Uint8Array) => chunks.push(chunk));

  let y = 0,
    page = 0;
  let columns = false;
  let pending: ColumnLine[] = [];
  type MeasuredFigure = { height: number; paint(): void };
  const openingFigures: MeasuredFigure[] = [];
  const afterIntro: MeasuredFigure[] = [];
  function releaseAfterIntro() {
    for (const figure of afterIntro) openingFigures.push(figure);
    afterIntro.length = 0;
  }
  function flushColumns() {
    if (!pending.length) return;
    const bottom = doc.page.height - 61;
    // After a spanning block, restart prose only if three body lines fit.
    const bodyLineHeight = design.body * (0.78 + 0.24 + design.leading);
    if (y > design.top && bottom - y < 3 * bodyLineHeight) newPage();
    y = flowColumns(pending, design.left, design.left + width + gutter, y, bottom, design.top, () => {
      newPage();
      return y;
    });
    pending = [];
  }
  function spanWidth() {
    flushColumns();
    columns = false;
    width = fullWidth;
    if (y > design.top) y += 9;
  }
  function resumeBody() {
    columns = twoColumnBody;
    width = columns ? columnWidth : fullWidth;
  }
  function gap(n: number) {
    if (columns && pending.length) pending[pending.length - 1].height += n;
    else y += n;
  }
  const fullWidth = design.trim[0] - design.left - design.right;
  const gutter = 18;
  const columnWidth = (fullWidth - gutter) / 2;
  const displaySize = 12;
  const blocks = manuscript(paper.readme);
  const displays = blocks.filter((token) => token.type === 'display_equation');
  function displaysFitColumn() {
    if (!displays.length) return true;
    // Probe in a separate TeX context so measuring cannot change labels or
    // macros during rendering. Choose the reading order once per paper.
    const measure = equationLayout();
    try {
      return displays.every((token) => measure(token.content, displaySize, true).width * 0.9 <= columnWidth);
    } catch {
      // A display may depend on a definition in preceding inline math.
      // Use the wider layout; render in source order with normal error reporting.
      return false;
    }
  }
  const twoColumnBody = displaysFitColumn();
  let width = fullWidth,
    margin: number = design.left;
  const accent = design.accent;
  const ink = accent;
  const muted = ink;
  const linkInk = ink;
  function line(x1: number, x2: number, at: number, color: string, weight = 0.5) {
    doc.save().moveTo(x1, at).lineTo(x2, at).lineWidth(weight).strokeColor(color).stroke().restore();
  }

  const title = metadataSpans(paper.metadata.title);
  function shortTitle() {
    // Only use whole words in the running head. Leave formulas in the title block.
    const words: string[] = [];
    doc.font('italic').fontSize(8.5);
    for (const span of title) {
      if (span.math) return words.length ? words.join(' ') + '…' : '';
      for (const word of span.text.split(/\s+/).filter(Boolean)) {
        if (doc.widthOfString([...words, word].join(' ') + '…') > fullWidth * 0.62) {
          const lead = words.join(' ');
          const clause = /^(.{24,}?)[;:]\s/u.exec(lead);
          return clause?.[1] ?? (lead ? lead + '…' : '');
        }
        words.push(word);
      }
    }
    return words.join(' ');
  }
  const runningTitle = shortTitle();
  const beginPage = () => {
    doc.addPage();
    page++;
    margin = design.left;
    const bottom = doc.page.height - 40;
    {
      const right = margin + fullWidth;
      const prefix = digest.slice(0, 12);
      doc.font('sansBold').fontSize(9).fillColor(ink).text('SCI', margin, 23, { baseline: 'alphabetic', lineBreak: false });
      if (page === 1) {
        const labelX = margin + doc.widthOfString('SCI') + 4;
        doc.font('sans').fontSize(9).fillColor('#444444').text('· AI-generated research', labelX, 23, {
          baseline: 'alphabetic',
          lineBreak: false,
        });
        const address = 'https://sciscape.io/p/' + prefix;
        doc
          .font('sans')
          .fontSize(8)
          .fillColor('#444444')
          .text(address, right - doc.widthOfString(address), 23, {
            baseline: 'alphabetic',
            lineBreak: false,
            link: url,
          });
      } else if (runningTitle) {
        doc
          .font('italic')
          .fontSize(8.5)
          .fillColor('#444444')
          .text(runningTitle, right - doc.widthOfString(runningTitle), 23, {
            baseline: 'alphabetic',
            lineBreak: false,
          });
      }
      line(margin, right, 29, ink, 0.55);
      line(margin, right, bottom - 6, '#bbbbbb', 0.4);
      const baseline = bottom + 7;
      const opts = { baseline: 'alphabetic' as const, lineBreak: false };
      doc.font('sans').fontSize(7).fillColor('#555555').text('SCI ID', margin, baseline, opts);
      const hashX = margin + doc.widthOfString('SCI ID') + 5;
      doc.font('mono').fontSize(7).text(prefix, hashX, baseline, opts);
      const suffixX = hashX + doc.widthOfString(prefix) + 0.6;
      doc.text(digest.slice(12), suffixX, baseline, opts);
      doc.link(hashX, baseline - 7, suffixX - hashX + doc.widthOfString(digest.slice(12)), 9, url);
      doc.font('body').fontSize(9).fillColor(ink);
      const pageX = right - doc.widthOfString(String(page));
      doc.text(String(page), pageX, baseline, opts);
      if (proofTime) {
        doc
          .font('body')
          .fontSize(8)
          .fillColor('#444444')
          .text(proofTime, right - 24 - doc.widthOfString(proofTime), baseline, opts);
      }
    }
    y = design.top;
  };
  function placeOpeningFigures() {
    const bottom = doc.page.height - 61;
    while (openingFigures.length) {
      const next = openingFigures[0];
      if (y > design.top && y + next.height > bottom) break;
      openingFigures.shift();
      next.paint();
    }
  }
  function newPage(required = 0) {
    do {
      beginPage();
      placeOpeningFigures();
    } while (y > design.top && y + required > doc.page.height - 61);
  }
  newPage();
  const ensure = (height: number) => {
    if (y + height <= doc.page.height - 61) return;
    newPage(height);
  };
  const equation = equationLayout();
  function mathPiece(tex: string, size: number, display: boolean, available = width): Piece {
    const box = equation(tex, size, display);
    const scale = Math.min(1, available / box.width, 655 / (box.ascent + box.descent));
    const w = box.width * scale,
      ascent = box.ascent * scale,
      descent = box.descent * scale;
    return {
      width: w,
      ascent,
      descent,
      paint(x, baseline) {
        if (scale < 1) {
          doc
            .save()
            .translate(x, baseline - ascent)
            .scale(scale);
          drawSvg(doc, box.svg, 0, 0, {
            width: box.width,
            height: box.ascent + box.descent,
            assumePt: true,
          });
          doc.restore();
          return;
        }
        drawSvg(doc, box.svg, x, baseline - ascent, {
          width: w,
          height: ascent + descent,
          assumePt: true,
        });
      },
    };
  }

  function layoutLines(
    spans: LayoutSpan[],
    size: number,
    defaultFont: string,
    color: string,
    available: number,
    alignment: 'left' | 'justify' | 'balance' = 'left',
  ) {
    const lines: { pieces: Piece[]; ascent: number; height: number }[] = [];
    let pieces: Piece[] = [],
      used = 0,
      space = 0;
    function flush() {
      if (!pieces.length) return;
      const ascent = Math.max(size * 0.78, ...pieces.map((p) => p.ascent));
      const descent = Math.max(size * 0.24, ...pieces.map((p) => p.descent));
      lines.push({
        pieces,
        ascent,
        height: ascent + descent + size * design.leading,
      });
      pieces = [];
      used = 0;
      space = 0;
    }
    type Word = { pieces: Piece[]; width: number; space: number; text: string };
    const words: Word[] = [];
    function blank(width: number): Piece {
      return { width, ascent: 0, descent: 0, paint() {} };
    }
    function finishRun() {
      const groups: Word[] = [];
      for (let i = 0; i < words.length; ) {
        const word = words[i];
        const end = i + scientificGroupLength(words, i);
        groups.push(word);
        i++;
        while (i < end && word.width + words[i].space + words[i].width <= available) {
          const next = words[i++];
          word.pieces.push(blank(next.space), ...next.pieces);
          word.width += next.space + next.width;
        }
      }
      let first = 0;
      const justify = alignment === 'justify';
      for (const end of lineEnds(groups, available, alignment === 'balance', justify)) {
        let extra = 0;
        if (justify && end < groups.length) {
          let natural = 0,
            gaps = 0;
          for (let i = first; i < end; i++) {
            const word = groups[i];
            natural += word.width;
            if (i > first && word.space) {
              natural += word.space;
              gaps++;
            }
          }
          if (gaps) extra = Math.max(0, available - natural) / gaps;
        }
        for (let i = first; i < end; i++) {
          const word = groups[i];
          if (i > first && word.space) pieces.push(blank(word.space + extra));
          pieces.push(...word.pieces);
        }
        flush();
        first = end;
      }
      words.length = 0;
      space = 0;
      flush();
    }
    function add(p: Piece, text: string, hangPunctuation = false) {
      {
        let word = words[words.length - 1];
        if (!word || space || word.width + p.width > available + (hangPunctuation ? size * 0.45 : 0)) {
          word = { pieces: [], width: 0, space, text: '' };
          words.push(word);
        }
        word.pieces.push(p);
        word.text += text;
        word.width += p.width;
        space = 0;
        return;
      }
      // A period immediately after inline math may hang into the margin.
      const limit = hangPunctuation && !space ? available + size * 0.45 : available;
      if (used && used + space + p.width > limit) flush();
      if (space && used) {
        pieces.push({ width: space, ascent: 0, descent: 0, paint() {} });
        used += space;
      }
      pieces.push(p);
      used += p.width;
      space = 0;
    }
    for (const span of spans) {
      if (span.math) {
        add(mathPiece(span.text, size, false, available), span.text);
        continue;
      }
      const font = span.code ? 'mono' : span.bold ? 'bold' : span.italic ? 'italic' : defaultFont;
      const point = span.code ? size * 0.88 : size;
      const measure = (s: string) => doc.font(font).fontSize(point).widthOfString(s);
      let prefix = span.prefix;
      for (const part of span.text.match(/\n|[^\S\n]+|\S+/g) ?? []) {
        if (part === '\n') {
          finishRun();
          continue;
        }
        if (/^\s/.test(part)) {
          space += measure(part);
          continue;
        }
        const emit = (word: string) => {
          // Keep an affiliation mark with the first text fragment on a wrapped line.
          const leading = prefix;
          const leadingWidth = leading?.width ?? 0;
          prefix = undefined;
          add(
            {
              width: leadingWidth + measure(word),
              ascent: size * 0.78,
              descent: size * 0.24,
              paint(x, baseline) {
                leading?.paint(x, baseline);
                doc
                  .font(font)
                  .fontSize(point)
                  .fillColor(span.link ? linkInk : color)
                  .text(word, x + leadingWidth, baseline, {
                    baseline: 'alphabetic',
                    lineBreak: false,
                    link: span.link,
                  });
              },
            },
            span.code ? '\uFFFC' : word,
            /^[.,;:!?]$/.test(word),
          );
        };
        // Anchor offsets and font advances can differ by a fractional ULP.
        if (measure(part) + (prefix?.width ?? 0) <= available + 1e-7) emit(part);
        else {
          let group = '',
            advance = 0;
          for (const ch of part) {
            const w = measure(ch);
            // Long affiliations may contain kerning pairs that expand their total width.
            const nextWidth = span.prefix ? measure(group + ch) : advance + w;
            if (nextWidth + (prefix?.width ?? 0) > available && group) {
              emit(group);
              finishRun();
              group = ch;
              advance = w;
            } else {
              group += ch;
              advance = nextWidth;
            }
          }
          if (group) emit(group);
        }
      }
    }
    finishRun();
    return lines;
  }

  function paintLine(line: ReturnType<typeof layoutLines>[number], left: number, top: number) {
    for (const p of line.pieces) {
      p.paint(left, top + line.ascent);
      left += p.width;
    }
  }
  function paragraph(
    spans: LayoutSpan[],
    size: number,
    font = 'body',
    color: string = ink,
    indent = 0,
    keepNext = false,
    alignment: 'left' | 'justify' = 'left',
    listLabel = '',
  ) {
    const labelOffset = listLabel === '•' ? 7 : listLabel ? doc.font('body').fontSize(design.body).widthOfString(listLabel) + 3.5 : 0;
    let first = true;
    for (const line of layoutLines(spans, size, font, color, width - indent, alignment)) {
      const paintLabel = first && Boolean(listLabel);
      const paint = (x: number, top: number) => {
        if (paintLabel)
          doc
            .font('body')
            .fontSize(design.body)
            .fillColor(color)
            .text(listLabel, x + indent - labelOffset, top + line.ascent, {
              baseline: 'alphabetic',
              lineBreak: false,
            });
        paintLine(line, x + indent, top);
        // In columns, queuing prose can precede its actual page by a page turn.
        // A section heading alone also doesn't start the introduction.
        if (!keepNext && afterIntro.length) releaseAfterIntro();
      };
      if (columns) {
        pending.push({
          height: line.height,
          startsBlock: first,
          startsSection: first && keepNext,
          keepNext,
          paint,
        });
      } else {
        ensure(line.height);
        paint(margin, y);
        y += line.height;
      }
      first = false;
    }
  }

  function signingKey() {
    const size = 10;
    const iconSize = 10;
    const measure = (text: string) => doc.font('body').fontSize(size).widthOfString(text);
    const paintText = (text: string, x: number, baseline: number) => {
      doc.font('body').fontSize(size).fillColor(ink).text(text, x, baseline, { baseline: 'alphabetic', lineBreak: false });
    };
    const byline: LayoutSpan[] = [];
    for (const account of context?.accounts ?? []) {
      if (byline.length) byline.push({ text: ' · ' });
      const type = 'domain' in account ? 'domain' : account.type;
      const svg = accountIcons?.[type];
      const status = account.status === 'at-admission' ? ' (at admission)' : '';
      const id = 'domain' in account ? account.domain : account.id;
      if (!svg) {
        const affiliation = type === 'domain' ? id : `${type === 'github' ? 'GitHub' : 'Hugging Face'} @${id}`;
        byline.push({ text: (account.name ? `${account.name} (${affiliation})` : affiliation) + status });
        continue;
      }
      if (account.name) byline.push({ text: `${account.name} ` });
      const open = account.name ? '(' : '';
      const openWidth = measure(open);
      byline.push({
        text: id + (account.name ? ')' : '') + status,
        prefix: {
          width: openWidth + iconSize + 2.5,
          paint(x, baseline) {
            if (open) paintText(open, x, baseline);
            drawSvg(doc, svg, x + openWidth, baseline - 8, { width: iconSize, height: iconSize, assumePt: true });
          },
        },
      });
    }
    if (context?.revoked) byline.push({ text: byline.length ? ' · key revoked' : 'key revoked' });
    if (context?.accounts?.length) {
      const key = 'key ' + paper.manifest.publicKey.x;
      const separator = '  ·  ';
      const spanWidths = byline.map((span) => measure(span.text) + (span.prefix?.width ?? 0));
      const prefixWidth = spanWidths.reduce((total, w) => total + w, measure(separator));
      const keyWidth = doc.font('mono').fontSize(7.6).widthOfString(key);
      if (prefixWidth + keyWidth <= width && !byline.some((span) => span.text.includes('\n'))) {
        ensure(13);
        const baseline = y + 8;
        let x = margin;
        for (const [i, span] of byline.entries()) {
          span.prefix?.paint(x, baseline);
          paintText(span.text, x + (span.prefix?.width ?? 0), baseline);
          x += spanWidths[i];
        }
        paintText(separator, x, baseline);
        doc
          .font('mono')
          .fontSize(7.6)
          .fillColor('#444444')
          .text(key, margin + prefixWidth, baseline, {
            baseline: 'alphabetic',
            lineBreak: false,
          });
        y += 13;
        return;
      }
    }

    if (byline.length) {
      paragraph(byline, size, 'body');
      y += 2;
    }

    paragraph([{ text: 'Signing key   ' + paper.manifest.publicKey.x }], 7.6, 'mono', muted);
  }
  const abstract = metadataSpans(paper.metadata.abstract);
  {
    const measureTitle = (size: number) => layoutLines(title, size, 'bold', ink, width, 'balance');
    let rows = measureTitle(design.title);
    // A quarter point can rescue an entire line when a plain title only just overflows.
    if (rows.length > 1 && title.every((span) => !span.math)) {
      const tighter = measureTitle(design.title - 0.25);
      if (tighter.length < rows.length) rows = tighter;
    }
    for (const row of rows) {
      ensure(row.height);
      paintLine(row, margin, y);
      y += row.height;
    }
    y += 3;
    signingKey();
    y += 9;
    paragraph([{ text: 'Abstract  ', bold: true }, ...abstract], 9.4, 'body', ink, 0, false, 'justify');
    y += 7;
    line(margin, margin + width, y, accent, 0.8);
    y += 14;
    resumeBody();
  }

  const figures = paper.metadata.display ?? [];
  const drawn = new Set<string>();
  function measureFigure(i: number, manuscriptCaption?: Span[]) {
    const wide = true;
    const figureWidth = wide ? fullWidth : width;
    const figure = figures[i];
    const bytes = paper.files.get(figure.path);
    if (!bytes) throw new Error('Missing verified figure: ' + figure.path);
    // SCI display items are PNGs. Use only the supplied verified bytes.
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 24 || header.getUint32(0) !== 0x89504e47) throw new Error('Expected PNG: ' + figure.path);
    const imageWidth = header.getUint32(16),
      imageHeight = header.getUint32(20);
    const caption: Span[] = manuscriptCaption ?? [
      { text: 'Figure ' + (i + 1) + '. ', bold: true },
      ...metadataSpans(figure.caption ?? figure.path),
    ];
    const size = wide ? 9 : 10;
    const nativeScale = wide ? pngPointScale(header) : 1;
    const captionWidth = wide ? Math.min(figureWidth, Math.max(columnWidth, imageWidth * nativeScale)) : figureWidth;
    const captionLines = layoutLines(caption, size, 'body', ink, captionWidth);
    const captionHeight = captionLines.reduce((n, l) => n + l.height, 0);
    const maxHeight = wide ? Math.max(36, doc.page.height - design.top - 61 - 8 - Math.min(captionHeight, doc.page.height / 2)) : 275;
    const scale = Math.min(figureWidth / imageWidth, maxHeight / imageHeight, nativeScale);
    const w = imageWidth * scale,
      h = imageHeight * scale;
    const captionGap = wide ? 3 : 6;
    return {
      height: h + captionGap + captionHeight,
      paint() {
        doc.image(bytes.slice().buffer as ArrayBuffer, margin + (figureWidth - w) / 2, y, { width: w });
        y += h + captionGap;
        for (const row of captionLines) {
          // Only exceptionally long captions continue onto a fresh page.
          if (y + row.height > doc.page.height - 61) beginPage();
          paintLine(row, margin + (figureWidth - captionWidth) / 2, y);
          y += row.height;
        }
        y += wide ? 11 : 8;
        drawn.add(figure.path);
      },
    };
  }
  function drawFigure(i: number, manuscriptCaption?: Span[]) {
    spanWidth();
    const item = measureFigure(i, manuscriptCaption);
    ensure(item.height);
    item.paint();
    resumeBody();
  }

  const lists: { ordered: boolean; next: number; indent: number }[] = [];
  let marker = '',
    heading = 0,
    quoteDepth = 0,
    table = false,
    header = false;
  let cells: Span[][] = [];
  const repeatsTitle = blocks[0]?.type === 'heading_open' && blocks[0].tag === 'h1' && blocks[1]?.content === paper.metadata.title;
  const source = blocks.slice(repeatsTitle ? 3 : 0);
  const body = placeCallouts(
    source,
    figures.map((f) => f.path),
  );
  const tableIntros = new Set<number>();
  const listWidths = new Map<number, number>();
  {
    // Reserve the widest label once per list so 9. and 10. share a text edge.
    const levels: { index: number; next: number | null }[] = [];
    doc.font('body').fontSize(design.body);
    for (const [index, token] of body.entries()) {
      if (token.type === 'ordered_list_open' || token.type === 'bullet_list_open') {
        levels.push({
          index,
          next: token.type === 'ordered_list_open' ? Number(token.attrGet('start') ?? 1) : null,
        });
      } else if (token.type === 'ordered_list_close' || token.type === 'bullet_list_close') {
        levels.pop();
      } else if (token.type === 'list_item_open') {
        const level = levels[levels.length - 1];
        if (level.next !== null) {
          const width = doc.widthOfString(level.next++ + '.') + 3.5;
          listWidths.set(level.index, Math.max(width, listWidths.get(level.index) ?? 0));
        }
      }
    }
    const referenced = new Set(
      body.flatMap((t) =>
        (t.children ?? []).flatMap((child) => {
          if (child.type === 'image') return [child.attrGet('src')];
          if (child.type === 'link_open') return [child.attrGet('href')];
          return [];
        }),
      ),
    );
    for (const [i, figure] of figures.entries()) {
      if (referenced.has(figure.path)) continue;
      const queue = openingFigures.length ? afterIntro : openingFigures;
      queue.push(measureFigure(i));
    }
    placeOpeningFigures();
    for (let i = 0; i < body.length; i++) {
      if (body[i].type !== 'table_open') continue;
      for (let k = i - 2; k >= 1; k -= 3) {
        const t = body[k],
          before = body[k - 1];
        const markedTitle =
          k === i - 2 &&
          before.type === 'paragraph_open' &&
          ((body[k - 2]?.type === 'heading_close' &&
            layoutLines(readSpans(t.children ?? []), design.body, 'body', ink, fullWidth).length <= 3) ||
            /^(?:[\*_]{1,2})?Table\s+\d/i.test(t.content) ||
            /^(?:\*\*[^*]+\*\*|__[^_]+__)(?:\s*\([\s\S]*\))?\s*$/.test(t.content));
        if (t.type !== 'inline' || !(before.type === 'heading_open' || markedTitle)) break;
        tableIntros.add(k);
      }
    }
  }
  type RowLayout = ReturnType<typeof layoutLines>;
  type TableRow = { height: number; layouts: RowLayout[]; offsets: number[] };
  let tableCells: Span[][][] = [];
  let intros: { spans: Span[]; heading: number }[] = [];
  function drawTable() {
    if (!tableCells.length) return;
    const preferred = tableCells[0].map(() => 0);
    tableCells.forEach((row, r) =>
      row.forEach((cell, i) => {
        // One generous measure bounds the intrinsic width of verbose cells.
        const natural = layoutLines(cell, 8.5, r === 0 ? 'bold' : 'body', ink, width);
        for (const ln of natural) preferred[i] = Math.max(preferred[i], 9 + ln.pieces.reduce((n, p) => n + p.width, 0));
      }),
    );
    const numericColumns = preferred.map((_, i) => {
      const prefixes: (number | undefined)[] = [undefined];
      let left = 0,
        right = 0,
        hasInterval = false;
      for (const row of tableCells.slice(1)) {
        const cell = row[i];
        const value = cell
          .map((s) => s.text)
          .join('')
          .trim();
        if (/^(?:|[-–—]|N\/A|NA)$/i.test(value)) {
          prefixes.push(undefined);
          continue;
        }
        const prefix = numericPrefix(value);
        if (prefix === undefined || cell.length !== 1 || cell[0].math || cell[0].code) return undefined;
        doc.font(cell[0].bold ? 'bold' : cell[0].italic ? 'italic' : 'body').fontSize(8.5);
        const before = doc.widthOfString(prefix);
        left = Math.max(left, before);
        right = Math.max(right, doc.widthOfString(value) - before);
        hasInterval ||= /[(±]/.test(value);
        prefixes.push(before);
      }
      if (prefixes.every((p) => p === undefined)) return undefined;
      preferred[i] = Math.max(preferred[i], left + right + 9);
      return { prefixes, left, right, hasInterval };
    });
    const widths = tableWidths(preferred, width, Boolean(numericColumns[0]));
    const rows: TableRow[] = tableCells.map((cells, r) => {
      const offsets = cells.map((_, i) => {
        const col = numericColumns[i];
        const before = col?.prefixes[r];
        if (!col || before === undefined) return 0;
        const inner = widths[i] - 9;
        if (col.left >= inner) return 0;
        const anchor = col.hasInterval ? col.left : Math.max(col.left, inner - col.right);
        return anchor - before;
      });
      const layouts = cells.map((cell, i) =>
        layoutLines(cell, 8.5, r === 0 ? 'bold' : 'body', ink, Math.max(1, widths[i] - 9 - offsets[i])),
      );
      return {
        layouts,
        offsets,
        height: 7 + Math.max(...layouts.map((ls) => ls.reduce((n, l) => n + l.height, 0))),
      };
    });
    const labels = intros.map((i) =>
      layoutLines(i.spans, i.heading ? design.head : design.body, i.heading ? 'sansBold' : 'body', ink, width),
    );
    const labelHeight = labels.reduce((sum, ls) => sum + ls.reduce((n, l) => n + l.height, 4), 0);
    const header = rows[0];
    if (!header) return;
    let total = rows.reduce((n, r) => n + r.height, labelHeight);
    // Table padding has 2 pt of flexibility per row. Use it only when
    // the whole table will then fit, leaving the type and leading intact.
    const overrun = y + total - (doc.page.height - 61);
    let tighten = 0;
    if (overrun > 0 && overrun + 0.01 <= 2 * rows.length) {
      tighten = (overrun + 0.01) / rows.length;
      for (const row of rows) row.height -= tighten;
      total -= tighten * rows.length;
    }
    // A short table travels as a unit; long tables can start in the current
    // space with their title, column names, and at least one data row.
    const printable = doc.page.height - design.top - 61;
    const minimum = labelHeight + header.height + (rows[1]?.height ?? 0);
    if (minimum > printable || rows.slice(1).some((r) => r.height + header.height > printable))
      throw new Error('Table heading and row exceed the printable page');
    ensure(total <= printable * 0.5 ? total : minimum);
    for (const ls of labels) {
      for (const l of ls) {
        paintLine(l, margin, y);
        y += l.height;
      }
      y += 4;
    }
    function drawRow(row: TableRow) {
      let x = margin;
      row.layouts.forEach((ls, i) => {
        let at = y + 3 - tighten / 2;
        for (const l of ls) {
          const col = numericColumns[i];
          const alignEnd = row === header && col && !col.hasInterval;
          const offset = alignEnd ? Math.max(0, widths[i] - 9 - l.pieces.reduce((w, p) => w + p.width, 0)) : row.offsets[i];
          paintLine(l, x + 4 + offset, at);
          at += l.height;
        }
        x += widths[i];
      });
      y += row.height;
      if (row === header) line(margin, margin + width, y, ink, 0.45);
    }
    line(margin, margin + width, y, ink, 0.7);
    drawRow(header);
    for (const r of rows.slice(1)) {
      if (y + r.height > doc.page.height - 61) {
        line(margin, margin + width, y, ink, 0.55);
        newPage(header.height + r.height);
        line(margin, margin + width, y, ink, 0.7);
        drawRow(header);
      }
      drawRow(r);
    }
    line(margin, margin + width, y, ink, 0.7);
    y += 12;
    intros = [];
    tableCells = [];
  }
  for (let index = 0; index < body.length; index++) {
    const token = body[index];
    switch (token.type) {
      case 'heading_open':
        heading = Number(token.tag.slice(1));
        break;
      case 'heading_close':
        heading = 0;
        break;
      case 'blockquote_open':
        quoteDepth++;
        break;
      case 'blockquote_close':
        quoteDepth--;
        break;
      case 'ordered_list_open':
      case 'bullet_list_open':
        lists.push({
          ordered: token.type === 'ordered_list_open',
          next: Number(token.attrGet('start') ?? 1),
          indent: (lists.at(-1)?.indent ?? 0) + (listWidths.get(index) ?? 7),
        });
        break;
      case 'ordered_list_close':
      case 'bullet_list_close':
        lists.pop();
        break;
      case 'list_item_open': {
        const list = lists[lists.length - 1];
        marker = list.ordered ? list.next++ + '. ' : '• ';
        break;
      }
      case 'list_item_close':
        marker = '';
        break;
      case 'table_open':
        spanWidth();
        table = true;
        break;
      case 'table_close':
        table = false;
        {
          drawTable();
          resumeBody();
        }
        break;
      case 'thead_open':
        header = true;
        break;
      case 'thead_close':
        header = false;
        break;
      case 'tbody_open':
      case 'tbody_close':
      case 'th_open':
      case 'th_close':
      case 'td_open':
      case 'td_close':
        break;
      case 'tr_open':
        cells = [];
        break;
      case 'tr_close': {
        {
          tableCells.push(cells);
          break;
        }
        const cellWidth = width / cells.length;
        const layouts = cells.map((spans) => layoutLines(spans, 8.5, header ? 'bold' : 'body', ink, cellWidth - 9));
        const h = Math.max(...layouts.map((lines) => lines.reduce((n, line) => n + line.height, 0))) + 7;
        if (h > doc.page.height - 110) throw new Error('Table row exceeds the printable page');
        ensure(h);
        layouts.forEach((lines, i) => {
          let top = y + 3;
          for (const line of lines) {
            paintLine(line, margin + cellWidth * i + 4, top);
            top += line.height;
          }
        });
        y += h;
        doc
          .moveTo(margin, y)
          .lineTo(margin + width, y)
          .lineWidth(0.35)
          .strokeColor('#c3c9cb')
          .stroke();
        break;
      }
      case 'hr':
        if (columns) {
          const w = width;
          pending.push({
            height: 12,
            startsBlock: true,
            paint: (x, y) => line(x, x + w, y + 4, muted),
          });
          break;
        }
        ensure(12);
        y += 4;
        doc
          .moveTo(margin, y)
          .lineTo(margin + width, y)
          .stroke();
        y += 8;
        break;
      case 'paragraph_open':
      case 'paragraph_close':
        break;
      case 'inline': {
        const children = token.children ?? [];
        if (children.length === 1 && children[0].type === 'image' && !table) {
          const figureIndex = figures.findIndex((figure) => figure.path === children[0].attrGet('src'));
          if (figureIndex >= 0) {
            const next = body[index + 3];
            const label = next?.content.replace(/^[*_]+/, '');
            const hasCaption =
              body[index + 2]?.type === 'paragraph_open' &&
              next?.type === 'inline' &&
              new RegExp('^Fig(?:ure)?\\.?\\s+' + (figureIndex + 1) + '\\b', 'i').test(label ?? '');
            drawFigure(figureIndex, hasCaption ? readSpans(next.children ?? []) : undefined);
            if (hasCaption) index += 3;
            break;
          }
        }
        const spans = readSpans(children);
        if (tableIntros.has(index)) {
          intros.push({ spans, heading });
          break;
        }
        if (table) {
          cells.push(spans);
          break;
        }
        const listLabel = marker.trimEnd();
        if (marker && !listLabel) spans.unshift({ text: marker });
        marker = '';
        {
          if (heading) {
            if (!columns) ensure(50);
            gap(9);
          }

          paragraph(
            spans,
            heading ? (heading <= 2 ? design.head : design.head * 0.83) : design.body,
            heading ? 'sansBold' : 'body',
            heading ? accent : ink,
            (lists.at(-1)?.indent ?? 0) + quoteDepth * 7,
            Boolean(heading),
            !heading && !lists.length ? 'justify' : 'left',
            listLabel,
          );
          gap(heading ? 2 : 4);
        }
        break;
      }
      case 'display_equation': {
        const p = mathPiece(token.content, displaySize, true);
        const h = p.ascent + p.descent;
        if (columns) {
          const w = width;
          pending.push({
            height: h + 9,
            startsBlock: true,
            paint: (x, top) => p.paint(x + (w - p.width) / 2, top + p.ascent + 2),
          });
          break;
        }
        ensure(h + 10);
        p.paint(margin + (width - p.width) / 2, y + p.ascent + 2);
        y += h + 9;
        break;
      }
      case 'fence':
      case 'code_block':
        if (!columns) ensure(Math.min(4, token.content.trimEnd().split('\n').length) * 14);
        for (const line of token.content.trimEnd().split('\n')) {
          if (line) paragraph([{ text: line, code: true }], 10);
          else gap(12);
        }
        gap(6);
        break;
      default:
        throw new Error('Unsupported Markdown block: ' + token.type);
    }
  }

  if (openingFigures.length || afterIntro.length) {
    flushColumns();
    // Short or prose-free manuscripts can finish before the next page turn.
    releaseAfterIntro();
    placeOpeningFigures();
    while (openingFigures.length) newPage();
  }
  for (const [i, figure] of figures.entries()) if (!drawn.has(figure.path)) drawFigure(i);

  flushColumns();
  const citations = paper.metadata.citations;
  if (citations?.length) {
    columns = false;
    width = fullWidth;
    const secondaryInk = '#555555';
    const numberGap = 3.5;
    const headingFont = 'sansBold';
    const inset =
      doc
        .font('mono')
        .fontSize(8)
        .widthOfString(citations.length + '.') + numberGap;
    const contentWidth = width - inset;
    const bottom = doc.page.height - 61;
    function citationHeading(continued: boolean) {
      if (continued) newPage();
      paragraph([{ text: continued ? 'SCI citations (continued)' : 'SCI citations' }], design.head, headingFont);
      y += 6;
    }
    function measureCitation(c: NonNullable<VerifiedPaper['metadata']['citations']>[number]) {
      const relation = c.relations?.join(', ') ?? '';
      const relationWidth = doc.font('sans').fontSize(8).widthOfString(relation);
      const prefixWidth = relation ? relationWidth + 4 : 0;
      const title = c.target.startsWith('sci:sha256:') ? context?.citationTitles?.[c.target]?.trim() : undefined;
      const target = layoutLines(
        title ? metadataSpans(title) : [{ text: c.target }],
        title ? design.body : 8.5,
        title ? 'bold' : 'monoSemibold',
        '#000000',
        contentWidth - prefixWidth,
      );
      if (title) target.push(...layoutLines([{ text: c.target }], 7.6, 'mono', secondaryInk, contentWidth));
      const reason = layoutLines([{ text: c.reason ?? '' }], design.body, 'body', secondaryInk, contentWidth);
      const rows = [...target, ...reason];
      const internalGap = reason.length ? 1 : 0;
      const entryHeight = rows.reduce((height, row) => height + row.height, internalGap);
      return { relation, prefixWidth, target, rows, internalGap, entryHeight };
    }
    const opening = citations.slice(0, 2).map(measureCitation);
    const headingHeight = layoutLines([{ text: 'SCI citations' }], design.head, headingFont, ink, width).reduce(
      (h, row) => h + row.height,
      6,
    );
    const openingHeight = opening.reduce((h, entry, i) => h + entry.entryHeight + (i ? 5 : 0), headingHeight);
    const minimum = openingHeight <= bottom - design.top ? openingHeight : headingHeight + opening[0].entryHeight;
    if (y > design.top) {
      if (y + 24 + minimum <= bottom) y += 24;
      else newPage();
    }
    citationHeading(false);
    for (const [i, c] of citations.entries()) {
      const { relation, prefixWidth, target, rows, internalGap, entryHeight } = opening[i] ?? measureCitation(c);
      // Keep ordinary entries intact. An exceptionally long URL can flow across pages.
      if (i && y + entryHeight > bottom) citationHeading(true);
      const number = String(i + 1) + '.';
      const baseline = y + target[0].ascent;
      const numberWidth = doc.font('mono').fontSize(8).widthOfString(number);
      doc.fillColor('#000000').text(number, margin + inset - numberGap - numberWidth, baseline, {
        lineBreak: false,
        baseline: 'alphabetic',
      });
      if (relation)
        doc
          .font('sans')
          .fontSize(8)
          .fillColor(secondaryInk)
          .text(relation, margin + inset, baseline, {
            lineBreak: false,
            baseline: 'alphabetic',
          });
      const href = c.target.startsWith('doi:')
        ? 'https://doi.org/' + c.target.slice(4)
        : c.target.startsWith('sci:sha256:')
          ? 'https://sciscape.io/p/' + c.target.slice(11)
          : /^https?:\/\//i.test(c.target)
            ? c.target
            : undefined;
      for (const [j, row] of rows.entries()) {
        if (j === target.length) y += internalGap;
        if (y + row.height > bottom) citationHeading(true);
        const x = margin + inset + (j === 0 ? prefixWidth : 0);
        paintLine(row, x, y);
        if (j < target.length && href)
          doc.link(
            x,
            y,
            row.pieces.reduce((n, p) => n + p.width, 0),
            row.height,
            href,
          );
        y += row.height;
      }
      y += 5;
    }
  }
  const finished = new Promise<void>((resolve, reject) => {
    doc.once('end', resolve);
    doc.once('error', reject);
  });
  doc.end();
  await finished;
  const pdf = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.byteLength, 0));
  let position = 0;
  for (const chunk of chunks) {
    pdf.set(chunk, position);
    position += chunk.byteLength;
  }
  return pdf;
}
