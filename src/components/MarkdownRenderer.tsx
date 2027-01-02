import { Check, Copy, WrapText } from 'lucide-react';
import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { normalizeProviderResponseToUI } from '../../shared/response-ui';
import { ResponseUIRenderer } from './ResponseUIRenderer';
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

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch',
  'case', 'break', 'continue', 'default', 'try', 'catch', 'finally', 'throw', 'new', 'class',
  'extends', 'implements', 'interface', 'type', 'enum', 'import', 'from', 'export', 'as',
  'async', 'await', 'yield', 'typeof', 'instanceof', 'in', 'of', 'true', 'false', 'null',
  'undefined', 'void', 'def', 'elif', 'except', 'raise', 'with', 'lambda', 'pass', 'None',
  'True', 'False', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET',
  'DELETE', 'CREATE', 'TABLE', 'ALTER', 'DROP', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON',
  'GROUP', 'BY', 'ORDER', 'LIMIT', 'AND', 'OR', 'NOT', 'NULL', 'PRIMARY', 'KEY', 'TEXT',
  'INTEGER', 'BOOLEAN', 'select', 'from', 'where', 'insert', 'into', 'values', 'update',
  'delete', 'create', 'table', 'join', 'order', 'group', 'limit', 'and', 'or', 'not',
  'echo', 'fi', 'then', 'done', 'export', 'sudo', 'npm', 'npx', 'git', 'curl',
]);

const TYPES = new Set([
  'string', 'number', 'boolean', 'unknown', 'any', 'never', 'object', 'Promise', 'Array',
  'Record', 'Map', 'Set', 'Date', 'Error', 'Response', 'Request', 'ReactNode', 'HTMLElement',
  'int', 'float', 'str', 'bool', 'list', 'dict', 'tuple',
]);

type TokenKind = 'plain' | 'kw' | 'str' | 'num' | 'com' | 'fn' | 'type' | 'op';

function tokenizeLine(line: string, lang: string): Array<{ kind: TokenKind; text: string }> {
  if (!line) return [{ kind: 'plain', text: '' }];
  const tokens: Array<{ kind: TokenKind; text: string }> = [];
  let i = 0;

  const isHashComment = lang === 'python' || lang === 'py' || lang === 'bash' || lang === 'sh' || lang === 'shell' || lang === 'yaml' || lang === 'yml';
  const isSqlComment = lang === 'sql';

  while (i < line.length) {
    // Line comments
    if (
      (line[i] === '/' && line[i + 1] === '/') ||
      (isHashComment && line[i] === '#') ||
      (isSqlComment && line[i] === '-' && line[i + 1] === '-')
    ) {
      tokens.push({ kind: 'com', text: line.slice(i) });
      break;
    }

    // Strings
    if (line[i] === '"' || line[i] === "'" || line[i] === '`') {
      const quote = line[i];
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'str', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(line[i]) && (i === 0 || !/[a-zA-Z_$]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && /[0-9a-fA-FxXoObB._]/.test(line[j])) j++;
      tokens.push({ kind: 'num', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Identifiers / keywords / types / function calls
    if (/[a-zA-Z_$]/.test(line[i])) {
      let j = i + 1;
      while (j < line.length && /[a-zA-Z0-9_$-]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (KEYWORDS.has(word)) {
        tokens.push({ kind: 'kw', text: word });
      } else if (TYPES.has(word) || /^[A-Z][a-zA-Z0-9]+$/.test(word)) {
        tokens.push({ kind: 'type', text: word });
      } else if (line[j] === '(') {
        tokens.push({ kind: 'fn', text: word });
      } else {
        tokens.push({ kind: 'plain', text: word });
      }
      i = j;
      continue;
    }

    // Operators
    if (/[=<>!+\-*/%&|^~?:]/.test(line[i])) {
      let j = i + 1;
      while (j < line.length && /[=<>!+\-*/%&|^~?:]/.test(line[j])) j++;
      tokens.push({ kind: 'op', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Plain run
    let j = i + 1;
    while (j < line.length && !/["'`0-9a-zA-Z_$=<>!+\-*/%&|^~?:#]/.test(line[j])) j++;
    tokens.push({ kind: 'plain', text: line.slice(i, j) });
    i = j;
  }

  return tokens;
}

const TOKEN_CLASS: Record<TokenKind, string> = {
  plain: '',
  kw: 'zapp-tok-kw',
  str: 'zapp-tok-str',
  num: 'zapp-tok-num',
  com: 'zapp-tok-com',
  fn: 'zapp-tok-fn',
  type: 'zapp-tok-type',
  op: 'zapp-tok-op',
};

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  const lines = useMemo(() => {
    const rawLines = code.split('\n');
    if (rawLines.length > 400) {
      return null;
    }
    return rawLines.map((line) => tokenizeLine(line, language));
  }, [code, language]);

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
    <div className="my-3.5 overflow-hidden rounded-xl border border-zinc-200 dark:border-[#23232c] bg-[#0d0d11] text-zinc-100">
      <div className="flex items-center justify-between border-b border-[#23232c] bg-[#14141a] px-3.5 py-2 text-xs text-zinc-400">
        <span className="font-mono lowercase text-[12px] text-zinc-300">{language || 'text'}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            aria-pressed={wrap}
            title={wrap ? 'Disable line wrap' : 'Wrap lines'}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
              wrap ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200'
            }`}
          >
            <WrapText className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Wrap</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy code'}</span>
          </button>
        </div>
      </div>
      <pre
        className={`p-3.5 text-[13px] leading-relaxed font-mono ${
          wrap ? 'whitespace-pre-wrap break-words' : 'overflow-x-auto'
        }`}
      >
        <code>
          {lines
            ? lines.map((lineTokens, li) => (
                <span key={li} className="block">
                  {lineTokens.length === 1 && lineTokens[0].text === ''
                    ? '\u200B'
                    : lineTokens.map((tok, ti) =>
                        tok.kind === 'plain' ? (
                          tok.text
                        ) : (
                          <span key={ti} className={TOKEN_CLASS[tok.kind]}>
                            {tok.text}
                          </span>
                        )
                      )}
                </span>
              ))
            : code}
        </code>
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

            if (lang === 'zapp-ui') {
              const env = normalizeProviderResponseToUI({
                userMessage: '',
                rawText: `\`\`\`zapp-ui\n${rawText}\n\`\`\``,
                isStreaming,
              });
              return (
                <ResponseUIRenderer
                  envelope={env}
                  messageId="md-inline"
                  isStreaming={isStreaming}
                  onFollowUpPrompt={onFollowUpPrompt}
                  onAddVisualTasks={onAddVisualTasks}
                />
              );
            }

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
                className="rounded-md bg-zinc-200/80 dark:bg-[#1f1f27] px-1.5 py-0.5 text-[0.84em] font-mono text-zinc-900 dark:text-zinc-100"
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
