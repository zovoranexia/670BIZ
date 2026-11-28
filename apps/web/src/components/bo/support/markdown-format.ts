/**
 * Toolbar formatting for the markdown editor. Pure text-in / text-out, dependency-free and written in
 * erasable TypeScript so the API test-suite can run it directly with Node.
 */

export type Format = 'bold' | 'italic' | 'heading' | 'ul' | 'ol' | 'quote' | 'code' | 'link';

/** Wraps the selection (or inserts a template) for a markdown format; returns the new text and selection. */
export function applyFormat(text: string, start: number, end: number, kind: Format): { text: string; start: number; end: number } {
  const sel = text.slice(start, end);
  const wrap = (mark: string, placeholder: string) => {
    const inner = sel || placeholder;
    return { text: text.slice(0, start) + mark + inner + mark + text.slice(end), start: start + mark.length, end: start + mark.length + inner.length };
  };
  /**
   * Prefixes every line the selection touches (or the caret's line when nothing is selected). The whole
   * lines are kept: text before the caret or the selection on its first line must not be dropped.
   */
  const linePrefix = (prefix: (i: number) => string, placeholder: string) => {
    const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = end;
    if (start === end) {
      const nl = text.indexOf('\n', start);
      lineEnd = nl === -1 ? text.length : nl;
    }
    const region = text.slice(lineStart, lineEnd);
    const block = (region.trim() ? region : placeholder).split('\n').map((l, i) => prefix(i) + l).join('\n');
    return { text: text.slice(0, lineStart) + block + text.slice(lineEnd), start: lineStart, end: lineStart + block.length };
  };
  switch (kind) {
    case 'bold':
      return wrap('**', 'bold');
    case 'italic':
      return wrap('*', 'italic');
    case 'code':
      return wrap('`', 'code');
    case 'heading':
      return linePrefix(() => '## ', 'Heading');
    case 'ul':
      return linePrefix(() => '- ', 'Item');
    case 'ol':
      return linePrefix((i) => `${i + 1}. `, 'Item');
    case 'quote':
      return linePrefix(() => '> ', 'Quote');
    case 'link': {
      const label = sel || 'link text';
      const url = 'https://';
      const out = text.slice(0, start) + `[${label}](${url})` + text.slice(end);
      const urlStart = start + label.length + 3;
      return { text: out, start: urlStart, end: urlStart + url.length };
    }
  }
}
