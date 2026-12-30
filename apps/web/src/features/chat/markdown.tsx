import { CodeBlock } from '@yoke/ui';
import { memo } from 'react';
import ReactMarkdown, { type Components, defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Of the syntax tree of the text itself. */
interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: { hProperties: { className: string } };
}

/**
 * A person means the line breaks they type, which Markdown would join. HTML is shown as text, so a pasted
 * piece of it keeps its lines and their indentation.
 */
const keepLines = () => (tree: MdastNode) => {
  const visit = (node: MdastNode, isBlock: boolean): MdastNode[] => {
    const { type, value, children } = node;
    if (type === 'text' && value?.includes('\n')) {
      return value.split('\n').flatMap((line, index) => {
        const text = { type: 'text', value: line };
        return index === 0 ? [text] : [{ type: 'break' }, text];
      });
    }
    if (type === 'html' && isBlock) {
      return [
        {
          type: 'paragraph',
          children: [node],
          data: { hProperties: { className: 'whitespace-pre-wrap' } },
        },
      ];
    }
    if (children) {
      const holdsText = ['paragraph', 'heading', 'tableCell'].includes(type);
      node.children = children.flatMap((child) => visit(child, isBlock && !holdsText));
    }
    return [node];
  };
  visit(tree, true);
};

/** Written by a person for an agent: no address within the app, and nothing that opens another program. */
const webAddress = (url: string) => (/^(?:https?|mailto):/i.test(url) ? defaultUrlTransform(url) : '');

const textOf = (node: HastNode): string => node.value ?? (node.children ?? []).map(textOf).join('');

function languageOf(code: HastNode | undefined): string {
  const classes: unknown = code?.properties?.['className'];
  const names = Array.isArray(classes) ? classes.map(String) : [];
  const prefix = 'language-';
  return names.find((name) => name.startsWith(prefix))?.slice(prefix.length) ?? 'Code';
}

const linkClassName = 'rounded-sm text-brand underline underline-offset-4 hover:decoration-2';

/** Headings of a message stay below the headings of the page and close to the text size. */
const components: Components = {
  h1: ({ children }) => <h3 className="text-lg font-semibold">{children}</h3>,
  h2: ({ children }) => <h3 className="text-base font-semibold">{children}</h3>,
  h3: ({ children }) => <h4 className="font-semibold">{children}</h4>,
  h4: ({ children }) => <h5 className="font-semibold">{children}</h5>,
  h5: ({ children }) => <h6 className="font-semibold">{children}</h6>,
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noreferrer noopener" className={linkClassName}>
        {children}
      </a>
    ) : (
      // Its address was refused, so it leads nowhere.
      <span>{children}</span>
    ),
  // Loading a picture would tell its server that, and when, someone reads this, and the address can
  // carry data out of the conversation. So a picture is a link the reader can choose to follow.
  img: ({ src, alt }) => {
    const label = alt ? `Image: ${alt}` : 'Image';
    return typeof src === 'string' && src !== '' ? (
      <a href={src} target="_blank" rel="noreferrer noopener" className={linkClassName}>
        {label}
      </a>
    ) : (
      <span>{label}</span>
    );
  },
  pre: ({ node }) => {
    const code = (node as HastNode | undefined)?.children?.[0];
    return <CodeBlock title={languageOf(code)} code={code ? textOf(code).replace(/\n$/, '') : ''} />;
  },
  code: ({ children }) => (
    <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.85em] wrap-anywhere">{children}</code>
  ),
  ul: ({ children }) => <ul className="grid list-disc gap-1 pl-5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="grid list-decimal gap-1 pl-5">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="grid gap-2 border-l-2 border-border pl-4 text-muted-foreground">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div
      role="group"
      aria-label="Table"
      tabIndex={0}
      className="overflow-x-auto rounded-lg border border-border"
    >
      <table className="w-full text-sm [&_td]:border-t [&_td]:border-border [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium">
        {children}
      </table>
    </div>
  ),
};

const ANSWER = [remarkGfm];
const SENT = [remarkGfm, keepLines];

/**
 * Text of an agent, which is untrusted. HTML in it is shown as text (react-markdown never renders it),
 * and links with a scheme that could run code lose their address.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={ANSWER} components={components}>
      {text}
    </ReactMarkdown>
  );
});

/** What a person sent. The same, with their line breaks and for links to the web and mail only. */
export const SentMarkdown = memo(function SentMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={SENT} components={components} urlTransform={webAddress}>
      {text}
    </ReactMarkdown>
  );
});
