import { BusyMark, CodeBlock } from '@yoke/ui';
import { FileText } from 'lucide-react';
import { memo, type ReactNode, use, useState } from 'react';
import ReactMarkdown, { type Components, defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { type FileLink, fileLinkName, parseFileLink } from '../workspace/file-links.ts';
import { FileLinkContext, TextFolderContext } from '../workspace/open-workspace.ts';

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

/** A path on the machine of the session stays, for a button. It never becomes the address of a link. */
const withPaths = (transform: (url: string) => string) => (url: string) =>
  parseFileLink(url) ? url : transform(url);
const agentAddress = withPaths(defaultUrlTransform);
/** Written by a person for an agent: no address within the app, and nothing that opens another program. */
const webAddress = withPaths((url) => (/^(?:https?|mailto):/i.test(url) ? defaultUrlTransform(url) : ''));

const textOf = (node: HastNode): string => node.value ?? (node.children ?? []).map(textOf).join('');

function languageOf(code: HastNode | undefined): string {
  const classes: unknown = code?.properties?.['className'];
  const names = Array.isArray(classes) ? classes.map(String) : [];
  const prefix = 'language-';
  return names.find((name) => name.startsWith(prefix))?.slice(prefix.length) ?? 'Code';
}

const linkClassName = 'rounded-sm text-brand underline underline-offset-4 hover:decoration-2';

/** Where a link leads. Out of the app in a new tab, or to a file of the session, which opens beside this. */
function Target({ address, text, children }: { address: string; text: string; children: ReactNode }) {
  const file = parseFileLink(address);
  if (file) {
    return (
      <FileTarget file={file} text={text}>
        {children}
      </FileTarget>
    );
  }
  return (
    <a href={address} target="_blank" rel="noreferrer noopener" className={linkClassName}>
      {children}
    </a>
  );
}

function FileTarget({ file, text, children }: { file: FileLink; text: string; children: ReactNode }) {
  const open = use(FileLinkContext);
  const folder = use(TextFolderContext);
  const [opening, setOpening] = useState(false);
  // Without a session there is no such file.
  if (!open) return <span>{children}</span>;
  return (
    <button
      type="button"
      aria-label={fileLinkName(file, text)}
      aria-busy={opening}
      title={file.path}
      className={`${linkClassName} touch-target-text relative inline text-left wrap-anywhere`}
      onClick={() => {
        if (opening) return;
        setOpening(true);
        void open(file, folder).finally(() => {
          setOpening(false);
        });
      }}
    >
      {opening ? (
        <BusyMark className="mr-1 size-[1em] align-[-0.125em]" />
      ) : (
        <FileText aria-hidden className="mr-1 inline size-[1em] align-[-0.125em]" />
      )}
      {children}
    </button>
  );
}

/** Headings of a message stay below the headings of the page and close to the text size. */
const components: Components = {
  h1: ({ children }) => <h3 className="text-lg font-semibold">{children}</h3>,
  h2: ({ children }) => <h3 className="text-base font-semibold">{children}</h3>,
  h3: ({ children }) => <h4 className="font-semibold">{children}</h4>,
  h4: ({ children }) => <h5 className="font-semibold">{children}</h5>,
  h5: ({ children }) => <h6 className="font-semibold">{children}</h6>,
  a: ({ href, node, children }) =>
    href ? (
      <Target address={href} text={node ? textOf(node) : ''}>
        {children}
      </Target>
    ) : (
      // Its address was refused, so it leads nowhere.
      <span>{children}</span>
    ),
  // Loading a picture would tell its server that, and when, someone reads this, and the address can
  // carry data out of the conversation. So a picture is a link the reader can choose to follow.
  img: ({ src, alt }) => {
    const label = alt ? `Image: ${alt}` : 'Image';
    return typeof src === 'string' && src !== '' ? (
      <Target address={src} text={label}>
        {label}
      </Target>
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
 * and links with a scheme that could run code lose their address. A link to a path on the machine opens that
 * file in the workspace.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={ANSWER} components={components} urlTransform={agentAddress}>
      {text}
    </ReactMarkdown>
  );
});

/** What a person sent. The same, with their line breaks and for links to the web, mail and files of the session only. */
export const SentMarkdown = memo(function SentMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={SENT} components={components} urlTransform={webAddress}>
      {text}
    </ReactMarkdown>
  );
});
