import { Check, Copy } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FollowUpActionsBlock, RichVisualBlock } from './RichVisualBlock';

function isSafeUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('#')
  );
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-950 text-zinc-100">
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-3.5 py-1.5 text-xs text-zinc-400">
        <span className="font-mono">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-[13px] leading-relaxed font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
  onFollowUpPrompt?: (prompt: string) => void;
  onAddVisualTasks?: (steps: Array<{ title: string; owner?: string; timeframe?: string }>) => Promise<void> | void;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
  onFollowUpPrompt,
  onAddVisualTasks,
}: MarkdownRendererProps) {
  return (
    <div className="zapp-prose text-zinc-800 dark:text-zinc-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }: { href?: string; children?: ReactNode }) => {
            if (!isSafeUrl(href)) {
              return <span>{children}</span>;
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          code: ({ className, children, ...props }) => {
            const match = /language-([\w-]+)/.exec(className || '');
            const lang = (match?.[1] || '').toLowerCase();
            const rawText = String(children ?? '').replace(/\n$/, '');
            const isBlock = Boolean(match) || rawText.includes('\n');

            if (lang === 'zapp-visual') {
              return (
                <RichVisualBlock
                  rawJson={rawText}
                  isStreaming={isStreaming}
                  onAddVisualTasks={onAddVisualTasks}
                />
              );
            }

            if (lang === 'zapp-actions') {
              return (
                <FollowUpActionsBlock
                  rawJson={rawText}
                  isStreaming={isStreaming}
                  onSelectPrompt={onFollowUpPrompt}
                />
              );
            }

            if (isBlock) {
              return <CodeBlock language={lang} code={rawText} />;
            }
            return (
              <code
                className="rounded bg-zinc-200/80 dark:bg-zinc-800/90 px-1.5 py-0.5 text-[0.84em] font-mono text-zinc-900 dark:text-zinc-100"
                {...props}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => <>{children}</>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
