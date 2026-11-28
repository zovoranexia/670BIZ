/**
 * Small, SAFE markdown parser for knowledge-base articles and ticket replies.
 *
 * Safety model: the source is never treated as HTML. It is parsed into a typed tree (no "html" node
 * exists), text stays text, and every URL goes through `safeUrl` (http, https, mailto, tel and
 * relative links only; images http/https/relative only). The React view renders the tree with React
 * elements (escaped by React); `toHtml` serialises it with explicit escaping for e-mail / SSR.
 *
 * This file is dependency-free and uses only erasable TypeScript so it can also be executed directly
 * by Node (the API test-suite does that to unit-test the XSS cases).
 */

export type Inline =
  | { type: 'text'; value: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'code'; value: string }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'image'; src: string; alt: string }
  | { type: 'br' };

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; lang: string; value: string }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { type: 'hr' };

const MAX_DEPTH = 6;
const LOOKAHEAD = 1000;

// ------------------------------------------------------------------ URLs

/**
 * Returns a URL that is safe to put in href/src, or null. Whitelist, not blacklist: anything with an
 * unknown scheme (javascript:, data:, vbscript:, file:, blob: ...) is refused, including obfuscated
 * forms with embedded whitespace / control characters.
 */
export function safeUrl(raw: string, kind: 'link' | 'image' = 'link'): string | null {
  const url = raw.trim();
  if (!url || url.length > 2048) return null;
  // Browsers ignore tabs, newlines and other control characters inside a scheme: judge the value as the browser would.
  // eslint-disable-next-line no-control-regex
  const probe = url.replace(/[\u0000-\u0020\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\ufeff]/g, '').toLowerCase();
  if (/^https?:\/\/[^/\s]/.test(probe)) return url;
  if (kind === 'link' && (/^mailto:[^\s]+$/.test(probe) || /^tel:[+\d().-]+$/.test(probe))) return url;
  if (/^[/\\]{2}/.test(probe) || probe.startsWith('\\')) return null; // protocol-relative: browsers read "/\host" like "//host"
  if (probe.startsWith('/') || (kind === 'link' && probe.startsWith('#'))) return url;
  // A relative path must not contain a scheme-like prefix ("a:b").
  const colon = probe.indexOf(':');
  const stop = probe.search(/[/?#]/);
  if (colon === -1 || (stop !== -1 && stop < colon)) return /^[\w.~%@+-][^\s]*$/.test(url) && !probe.startsWith('.') ? url : null;
  return null;
}

// ------------------------------------------------------------------ inline

const PUNCT = '\\`*_{}[]()#+-.!|~<>"\'&';

function findClose(src: string, from: number, marker: string, end: number): number {
  for (let i = from; i < end; i++) {
    const c = src[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '`') {
      const close = src.indexOf('`', i + 1);
      if (close !== -1 && close < end) i = close;
      continue;
    }
    if (src.startsWith(marker, i)) return i;
  }
  return -1;
}

/** Index of the "]" matching the "[" at `open`, honouring nesting and escapes. */
function matchBracket(src: string, open: number): number {
  let depth = 0;
  const end = Math.min(src.length, open + LOOKAHEAD);
  for (let i = open; i < end; i++) {
    const c = src[i];
    if (c === '\\') i++;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return i;
  }
  return -1;
}

/** Parses "(url optional title)" starting at `open` (which must be "("); returns the url and the index after ")". */
function parseDestination(src: string, open: number): { url: string; next: number } | null {
  if (src[open] !== '(') return null;
  const end = Math.min(src.length, open + 2100);
  let i = open + 1;
  let depth = 1;
  let url = '';
  while (i < end && /\s/.test(src[i]!)) i++;
  for (; i < end; i++) {
    const c = src[i]!;
    if (c === '\\' && i + 1 < end) {
      url += src[++i];
    } else if (c === '(') {
      depth++;
      url += c;
    } else if (c === ')') {
      if (--depth === 0) return { url: url.trim(), next: i + 1 };
      url += c;
    } else if (/\s/.test(c)) {
      // An optional "title" may follow after whitespace: skip it up to the closing parenthesis.
      const close = src.indexOf(')', i);
      return close === -1 || close >= end ? null : { url: url.trim(), next: close + 1 };
    } else {
      url += c;
    }
  }
  return null;
}

const plain = (nodes: Inline[]): string =>
  nodes
    .map((n) => (n.type === 'text' || n.type === 'code' ? n.value : n.type === 'image' ? n.alt : n.type === 'br' ? ' ' : n.type === 'strong' || n.type === 'em' || n.type === 'link' ? plain(n.children) : ''))
    .join('');

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', value: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;

    if (c === '\\' && i + 1 < src.length && PUNCT.includes(src[i + 1]!)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (c === '\n') {
      if (buf.endsWith('  ')) {
        buf = buf.replace(/ +$/, '');
        flush();
        out.push({ type: 'br' });
      } else {
        buf = buf.replace(/ +$/, '') + ' ';
      }
      i++;
      while (src[i] === ' ') i++;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (src[i + run] === '`') run++;
      const fence = '`'.repeat(run);
      const close = src.indexOf(fence, i + run);
      if (close !== -1 && close - i < LOOKAHEAD * 8) {
        flush();
        out.push({ type: 'code', value: src.slice(i + run, close).replace(/\n/g, ' ').trim() });
        i = close + run;
        continue;
      }
      buf += fence;
      i += run;
      continue;
    }
    if ((c === '!' && src[i + 1] === '[') || c === '[') {
      const isImage = c === '!';
      const open = isImage ? i + 1 : i;
      const close = depth < MAX_DEPTH ? matchBracket(src, open) : -1;
      const dest = close !== -1 ? parseDestination(src, close + 1) : null;
      if (close !== -1 && dest) {
        const label = src.slice(open + 1, close);
        flush();
        if (isImage) {
          const safe = safeUrl(dest.url, 'image');
          const alt = plain(parseInline(label, depth + 1));
          if (safe) out.push({ type: 'image', src: safe, alt });
          else if (alt) out.push({ type: 'text', value: alt });
        } else {
          const children = parseInline(label, depth + 1);
          const safe = safeUrl(dest.url, 'link');
          if (safe) out.push({ type: 'link', href: safe, children });
          else out.push(...children); // unsafe destination: keep the visible text, drop the link
        }
        i = dest.next;
        continue;
      }
    }
    if ((c === '*' || c === '_') && depth < MAX_DEPTH) {
      const strong = src[i + 1] === c;
      const marker = strong ? c + c : c;
      const contentStart = i + marker.length;
      const prev = i > 0 ? src[i - 1]! : ' ';
      const next = src[contentStart] ?? ' ';
      // "_" inside a word is literal (snake_case); an opening marker must be followed by non-space.
      const canOpen = !/\s/.test(next) && !(c === '_' && /[A-Za-z0-9]/.test(prev));
      if (canOpen) {
        // One fixed search window per opener keeps the total work linear even for hostile input like "*a *a *a ...".
        const windowEnd = Math.min(src.length, contentStart + LOOKAHEAD);
        let close = findClose(src, contentStart, marker, windowEnd);
        while (close !== -1 && (close === contentStart || /\s/.test(src[close - 1]!) || (c === '_' && /[A-Za-z0-9]/.test(src[close + marker.length] ?? ' ')))) {
          close = findClose(src, close + 1, marker, windowEnd);
        }
        if (close !== -1) {
          flush();
          const children = parseInline(src.slice(contentStart, close), depth + 1);
          out.push({ type: strong ? 'strong' : 'em', children });
          i = close + marker.length;
          continue;
        }
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

// ------------------------------------------------------------------ blocks

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
// Linear-time on purpose: a lazy `(.*?)` followed by optional trailing groups backtracks quadratically on long runs of spaces.
const HEADING = /^ {0,3}(#{1,6})[ \t]+([^\n]*)$/;
const HR = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/;

const isBlank = (l: string) => l.trim() === '';

/** Heading text without the optional closing "#" sequence ("## Title ##") and trailing blanks. */
function headingText(raw: string): string {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '	')) end--;
  let hashes = end;
  while (hashes > 0 && raw[hashes - 1] === '#') hashes--;
  if (hashes < end && hashes > 0 && (raw[hashes - 1] === ' ' || raw[hashes - 1] === '	')) {
    end = hashes;
    while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '	')) end--;
  }
  return raw.slice(0, end);
}

const startsBlock = (l: string) => FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || ITEM.test(l);

export function parseBlocks(src: string, depth = 0): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`).test(lines[i]!)) body.push(lines[i++]!);
      i++; // closing fence (or end of input)
      blocks.push({ type: 'code', lang: fence[2] ?? '', value: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, children: parseInline(headingText(heading[2]!)) });
      i++;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) inner.push(QUOTE.exec(lines[i++]!)![1]!);
      blocks.push({ type: 'quote', children: depth < MAX_DEPTH ? parseBlocks(inner.join('\n'), depth + 1) : [{ type: 'paragraph', children: parseInline(inner.join('\n')) }] });
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]![0]!);
      const marker = item[2]!;
      const start = ordered ? Number.parseInt(marker, 10) : 1;
      const items: Block[][] = [];
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]!);
        if (!m || /\d/.test(m[2]![0]!) !== ordered || m[1]!.length > 3) break;
        const contentIndent = m[1]!.length + m[2]!.length + m[3]!.length;
        const chunk: string[] = [m[4]!];
        i++;
        // continuation: indented lines (nested lists, wrapped text) and blank lines followed by indented text
        while (i < lines.length) {
          const l = lines[i]!;
          if (isBlank(l)) {
            let j = i;
            while (j < lines.length && isBlank(lines[j]!)) j++;
            if (j < lines.length && /^ {2,}\S/.test(lines[j]!)) {
              chunk.push('');
              i++;
              continue;
            }
            break;
          }
          if (/^ {2,}\S/.test(l)) {
            chunk.push(l.slice(Math.min(contentIndent, l.length - l.trimStart().length)));
            i++;
            continue;
          }
          if (ITEM.test(l) || startsBlock(l)) break;
          chunk.push(l.trim()); // lazy continuation of the paragraph
          i++;
        }
        items.push(depth < MAX_DEPTH ? parseBlocks(chunk.join('\n'), depth + 1) : [{ type: 'paragraph', children: parseInline(chunk.join('\n')) }]);
        while (i < lines.length && isBlank(lines[i]!) && ITEM.test(lines[i + 1] ?? '')) i++;
      }
      blocks.push({ type: 'list', ordered, start, items });
      continue;
    }

    const para: string[] = [line];
    i++;
    while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines[i]!)) para.push(lines[i++]!);
    blocks.push({ type: 'paragraph', children: parseInline(para.join('\n').trim()) });
  }
  return blocks;
}

/** Entry point. Input is capped so a hostile document cannot make parsing expensive. */
export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.length > 200_000 ? source.slice(0, 200_000) : source);
}

// ------------------------------------------------------------------ HTML serialisation (escaped; for e-mail and tests)

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const isExternal = (href: string) => /^https?:\/\//i.test(href);

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
          return escapeHtml(n.value);
        case 'strong':
          return `<strong>${inlineHtml(n.children)}</strong>`;
        case 'em':
          return `<em>${inlineHtml(n.children)}</em>`;
        case 'code':
          return `<code>${escapeHtml(n.value)}</code>`;
        case 'br':
          return '<br>';
        case 'image':
          return `<img src="${escapeHtml(n.src)}" alt="${escapeHtml(n.alt)}" loading="lazy" referrerpolicy="no-referrer">`;
        case 'link':
          return `<a href="${escapeHtml(n.href)}"${isExternal(n.href) ? ' target="_blank" rel="noopener noreferrer nofollow"' : ''}>${inlineHtml(n.children)}</a>`;
      }
    })
    .join('');
}

/** Tight list item: a leading paragraph is rendered inline (no <p> wrapper). */
const itemHtml = (blocks: Block[]): string => (blocks[0]?.type === 'paragraph' ? inlineHtml(blocks[0].children) + (blocks.length > 1 ? blocksToHtml(blocks.slice(1)) : '') : blocksToHtml(blocks));

export function blocksToHtml(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case 'heading':
          return `<h${b.level}>${inlineHtml(b.children)}</h${b.level}>`;
        case 'paragraph':
          return `<p>${inlineHtml(b.children)}</p>`;
        case 'code':
          return `<pre><code>${escapeHtml(b.value)}</code></pre>`;
        case 'quote':
          return `<blockquote>${blocksToHtml(b.children)}</blockquote>`;
        case 'hr':
          return '<hr>';
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul';
          const start = b.ordered && b.start !== 1 ? ` start="${b.start}"` : '';
          return `<${tag}${start}>${b.items.map((it) => `<li>${itemHtml(it)}</li>`).join('')}</${tag}>`;
        }
      }
    })
    .join('\n');
}

export const markdownToHtml = (source: string): string => blocksToHtml(parseMarkdown(source));
