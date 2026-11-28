import { Fragment, useMemo } from 'react';
import { cn } from '@/lib/utils';
import { parseMarkdown, type Block, type Inline } from './markdown';

/**
 * Renders markdown as React elements. No raw HTML is ever injected: the parser has no HTML node, text is
 * escaped by React, and links/images only carry URLs that passed `safeUrl` (see markdown.ts).
 */

function renderInline(nodes: Inline[]): React.ReactNode {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'text':
        return <Fragment key={i}>{n.value}</Fragment>;
      case 'strong':
        return <strong key={i}>{renderInline(n.children)}</strong>;
      case 'em':
        return <em key={i}>{renderInline(n.children)}</em>;
      case 'code':
        return (
          <code key={i} className="rounded bg-surface-sunken px-1 py-0.5 font-mono text-[0.9em]">
            {n.value}
          </code>
        );
      case 'br':
        return <br key={i} />;
      case 'image':
        // eslint-disable-next-line @next/next/no-img-element
        return <img key={i} src={n.src} alt={n.alt} loading="lazy" referrerPolicy="no-referrer" className="my-2 h-auto max-w-full rounded-lg border border-border" />;
      case 'link': {
        const external = /^https?:\/\//i.test(n.href);
        return (
          <a key={i} href={n.href} {...(external ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})} className="font-medium text-brand-primary underline underline-offset-2 hover:no-underline">
            {renderInline(n.children)}
          </a>
        );
      }
    }
  });
}

const HEADING_CLASS: Record<number, string> = {
  1: 'mt-6 mb-3 font-display text-2xl font-extrabold',
  2: 'mt-6 mb-2 font-display text-xl font-bold',
  3: 'mt-5 mb-2 font-display text-lg font-bold',
  4: 'mt-4 mb-1.5 text-base font-bold',
  5: 'mt-4 mb-1 text-sm font-bold uppercase tracking-wide',
  6: 'mt-4 mb-1 text-sm font-semibold text-muted-foreground',
};

function renderItem(blocks: Block[]): React.ReactNode {
  // Tight list item: the leading paragraph is shown inline.
  const [first, ...rest] = blocks;
  if (first?.type === 'paragraph') {
    return (
      <>
        {renderInline(first.children)}
        {renderBlocks(rest)}
      </>
    );
  }
  return renderBlocks(blocks);
}

function renderBlocks(blocks: Block[]): React.ReactNode {
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'heading': {
        const Tag = `h${b.level}` as 'h1';
        return (
          <Tag key={i} className={HEADING_CLASS[b.level]}>
            {renderInline(b.children)}
          </Tag>
        );
      }
      case 'paragraph':
        return (
          <p key={i} className="my-3 leading-relaxed">
            {renderInline(b.children)}
          </p>
        );
      case 'code':
        return (
          <pre key={i} className="my-3 overflow-x-auto rounded-lg border border-border bg-surface-sunken p-3 font-mono text-sm" {...(b.lang ? { 'data-lang': b.lang } : {})}>
            <code>{b.value}</code>
          </pre>
        );
      case 'quote':
        return (
          <blockquote key={i} className="my-3 border-l-4 border-border-strong pl-4 text-muted-foreground">
            {renderBlocks(b.children)}
          </blockquote>
        );
      case 'hr':
        return <hr key={i} className="my-6 border-border" />;
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return (
          <Tag key={i} {...(b.ordered && b.start !== 1 ? { start: b.start } : {})} className={cn('my-3 space-y-1 pl-6', b.ordered ? 'list-decimal' : 'list-disc')}>
            {b.items.map((it, j) => (
              <li key={j}>{renderItem(it)}</li>
            ))}
          </Tag>
        );
      }
    }
  });
}

export function MarkdownView({ source, className }: { source: string; className?: string }) {
  const tree = useMemo(() => parseMarkdown(source), [source]);
  return <div className={cn('break-words text-sm text-foreground [&>:first-child]:mt-0 [&>:last-child]:mb-0', className)}>{renderBlocks(tree)}</div>;
}
