"use client";

import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const components: Components = {
  h1: ({ node, ...props }) => <div className="mt-2.5 text-base font-semibold" {...props} />,
  h2: ({ node, ...props }) => <div className="mt-2 text-sm font-semibold" {...props} />,
  h3: ({ node, ...props }) => <div className="mt-1.5 text-sm font-medium text-foreground/90" {...props} />,
  h4: ({ node, ...props }) => <div className="mt-1.5 text-sm font-medium text-foreground/90" {...props} />,
  p: ({ node, ...props }) => <p className="leading-relaxed" {...props} />,
  ul: ({ node, ...props }) => <ul className="my-1 list-disc space-y-0.5 pl-5" {...props} />,
  ol: ({ node, ...props }) => <ol className="my-1 list-decimal space-y-0.5 pl-5" {...props} />,
  strong: ({ node, ...props }) => <strong className="font-semibold" {...props} />,
  a: ({ node, ...props }) => (
    <a className="text-primary underline underline-offset-2" target="_blank" rel="noreferrer" {...props} />
  ),
  hr: () => <hr className="my-2 border-border" />,
  blockquote: ({ node, ...props }) => (
    <blockquote className="my-1 border-l-2 border-border pl-2.5 text-muted-foreground" {...props} />
  ),
  pre: ({ node, ...props }) => (
    <pre className="my-1.5 overflow-auto rounded-md bg-muted/70 p-2.5 text-xs leading-relaxed" {...props} />
  ),
  code: ({ node, className, children, ...rest }) => {
    const block = /language-/.test(className || "");

    return block ? (
      <code className={"font-mono text-xs " + (className || "")} {...rest}>
        {children}
      </code>
    ) : (
      <code className="break-all rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]" {...rest}>
        {children}
      </code>
    );
  },
  table: ({ node, ...props }) => (
    <div className="my-1.5 overflow-x-auto">
      <table className="w-full border-collapse text-xs" {...props} />
    </div>
  ),
  th: ({ node, ...props }) => (
    <th className="border border-border bg-muted/60 px-2 py-1 text-left font-medium" {...props} />
  ),
  td: ({ node, ...props }) => <td className="border border-border px-2 py-1 align-top" {...props} />,
};

export function Markdown({ text }: { text: string }) {
  return (
    <div className="min-w-0 space-y-1.5 text-sm [&>*:first-child]:mt-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
