import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Eye,
  FileText,
  Globe,
  Image as ImageIcon,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import type { AttachmentMeta, PastedContentItem, PresetId } from '../types';

export interface SuggestionCardItem {
  title: string;
  subtitle: string;
  tag: string;
  prompt: string;
  preset: PresetId;
}

export interface ComposerProps {
  input: string;
  onChangeInput: (val: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  listening: boolean;
  onToggleVoice: () => void;
  webResearchEnabled: boolean;
  webSearchToggle: boolean;
  onToggleWebSearch: () => void;
  uploading: boolean;
  streaming: boolean;
  onStop: () => void;
  onSend: () => void;
  attachments: AttachmentMeta[];
  onUploadFiles: (e: ChangeEvent<HTMLInputElement>, isImagePicker: boolean) => void;
  onRemoveAttachment: (att: AttachmentMeta) => void;
  pastedContents?: PastedContentItem[];
  onAddPastedContent?: (item: PastedContentItem) => void;
  onRemovePastedContent?: (id: string) => void;
  errorBanner: string;
  errorAction: { code?: string; canUseBasicAlternative?: boolean } | null;
  selectedPreset: PresetId;
  activeModelLabel?: string;
  onOpenModelSheet?: () => void;
  onSwitchFast: () => void;
  onOpenBilling: () => void;
  lastFailedAttempt: { prompt: string; preset: PresetId; regenerate: boolean } | null;
  onRetry: () => void;
  onDismissError: () => void;
  voiceNotice: string;
  onDismissVoiceNotice: () => void;
}

export function Composer({
  input,
  onChangeInput,
  onKeyDown,
  textareaRef,
  listening,
  onToggleVoice,
  webResearchEnabled,
  webSearchToggle,
  onToggleWebSearch,
  uploading,
  streaming,
  onStop,
  onSend,
  attachments,
  onUploadFiles,
  onRemoveAttachment,
  pastedContents = [],
  onAddPastedContent,
  onRemovePastedContent,
  errorBanner,
  errorAction,
  selectedPreset,
  activeModelLabel,
  onOpenModelSheet,
  onSwitchFast,
  onOpenBilling,
  lastFailedAttempt,
  onRetry,
  onDismissError,
  voiceNotice,
  onDismissVoiceNotice,
}: ComposerProps) {
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<PastedContentItem | null>(null);
  const [previewCopied, setPreviewCopied] = useState(false);

  const hasSendableContent = Boolean(input.trim() || attachments.length > 0 || pastedContents.length > 0);
  const canSend = hasSendableContent && !uploading && !streaming;

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setAttachMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [attachMenuOpen]);

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = e.clipboardData.getData('text');
    if (!text) return;
    const lines = text.split('\n');
    const lineCount = lines.length;
    if (text.length >= 350 || lineCount >= 6) {
      e.preventDefault();
      const words = text.trim().split(/\s+/).filter(Boolean).length;
      const firstLine = lines.find((l) => l.trim().length > 0)?.trim() || 'Pasted text';
      const cleanTitle = firstLine.length > 40 ? `${firstLine.slice(0, 40)}...` : firstLine;
      const newItem: PastedContentItem = {
        id: `pasted-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: cleanTitle || 'Pasted text',
        content: text,
        charCount: text.length,
        wordCount: words,
        lineCount,
        createdAt: new Date().toISOString(),
      };
      onAddPastedContent?.(newItem);
    }
  };

  const handleCopyPreview = () => {
    if (!previewItem) return;
    navigator.clipboard.writeText(previewItem.content);
    setPreviewCopied(true);
    setTimeout(() => setPreviewCopied(false), 2000);
  };

  return (
    <div className="shrink-0 bg-[var(--zapp-bg-canvas)] px-3 sm:px-6 pt-2 pb-[max(0.65rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-3xl space-y-2">
        {/* Error Banner */}
        {errorBanner && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-400">
            <span className="flex-1 min-w-[200px]">{errorBanner}</span>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {(errorAction?.canUseBasicAlternative || errorAction?.code === 'PLAN_RESTRICTED') &&
                selectedPreset !== 'zapp-fast' && (
                  <button
                    type="button"
                    onClick={onSwitchFast}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-red-400/40 px-2.5 py-1 font-medium hover:bg-red-500/15"
                  >
                    <span>Switch to Instant</span>
                  </button>
                )}
              {(errorAction?.code === 'INSUFFICIENT_CREDITS' || errorAction?.code === 'PLAN_RESTRICTED') && (
                <button
                  type="button"
                  onClick={onOpenBilling}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-xl bg-red-600 hover:bg-red-500 text-white px-3 py-1 font-medium transition-colors"
                >
                  <span>Upgrade / Top-Up</span>
                </button>
              )}
              {lastFailedAttempt && !streaming && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-red-400/40 px-2.5 py-1 font-medium hover:bg-red-500/15"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl hover:bg-red-500/15"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Voice Notice */}
        {voiceNotice && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2 text-[13px] text-[var(--zapp-text-primary)]">
            <span>{voiceNotice}</span>
            <button
              type="button"
              onClick={onDismissVoiceNotice}
              aria-label="Dismiss voice notice"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[var(--zapp-bg-surface)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Attachments Preview */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((att) =>
              att.previewUrl ? (
                <div
                  key={att.id}
                  className="relative inline-flex items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-1.5 pr-1.5 text-[12px] text-[var(--zapp-text-primary)]"
                >
                  <img
                    src={att.previewUrl}
                    alt={att.filename}
                    className="h-10 w-10 rounded-lg object-cover border border-[var(--zapp-border)] shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="truncate max-w-[130px] font-medium">{att.filename}</p>
                    <p className="text-[11px] text-[var(--zapp-text-muted)] font-mono tabular-nums">
                      {Math.max(1, Math.round(att.size_bytes / 1024))}KB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att)}
                    aria-label={`Remove ${att.filename}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-red-500 hover:bg-[var(--zapp-bg-elevated)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] pl-3 pr-1 py-1 text-[12px] text-[var(--zapp-text-primary)]"
                >
                  <FileText className="h-4 w-4 text-[#1F6FFF] shrink-0" />
                  <span className="truncate max-w-[150px]">{att.filename}</span>
                  <span className="text-[var(--zapp-text-muted)] font-mono tabular-nums text-[11px]">
                    {Math.max(1, Math.round(att.size_bytes / 1024))}KB
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att)}
                    aria-label={`Remove ${att.filename}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-red-500"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )
            )}
          </div>
        )}

        {/* Pasted Content Chips */}
        {pastedContents.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {pastedContents.map((item) => (
              <div
                key={item.id}
                className="group inline-flex items-center gap-2 rounded-xl border border-[#1F6FFF]/30 bg-[#1F6FFF]/8 pl-3 pr-1 py-1.5 text-[12px] text-[var(--zapp-text-primary)]"
              >
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  className="flex items-center gap-2 min-w-0 cursor-pointer text-left focus:outline-none"
                  title="Click to view pasted text"
                >
                  <FileText className="h-4 w-4 text-[#1F6FFF] shrink-0" />
                  <div className="min-w-0 max-w-[180px] sm:max-w-[240px]">
                    <p className="truncate font-medium">{item.title}</p>
                    <p className="text-[11px] text-[var(--zapp-text-muted)] font-mono tabular-nums">
                      {item.wordCount} words · {item.lineCount} lines
                    </p>
                  </div>
                  <Eye className="h-3.5 w-3.5 text-[#1F6FFF] shrink-0" />
                </button>
                {onRemovePastedContent && (
                  <button
                    type="button"
                    onClick={() => onRemovePastedContent(item.id)}
                    aria-label={`Remove ${item.title}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-red-500"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Unified ChatGPT-caliber Floating Composer Capsule */}
        <div className="rounded-[24px] border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 pt-2.5 pb-2 shadow-sm focus-within:border-[#1F6FFF]/80 transition-colors">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => onChangeInput(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={handlePaste}
            placeholder={listening ? 'Listening... speak now' : 'Ask Zapp anything...'}
            aria-label="Message input"
            className="w-full resize-none bg-transparent px-1.5 py-1 text-[15px] leading-relaxed text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:outline-none max-h-[180px]"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 min-w-0">
              <input
                ref={docInputRef}
                type="file"
                accept=".pdf,.docx,.txt,.csv,.md,.json"
                multiple
                className="hidden"
                onChange={(e) => onUploadFiles(e, false)}
              />
              <input
                ref={imageInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,image/*"
                multiple
                className="hidden"
                onChange={(e) => onUploadFiles(e, true)}
              />

              {/* Attachment + Popover */}
              <div className="relative shrink-0" ref={attachMenuRef}>
                <button
                  type="button"
                  disabled={uploading || streaming}
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  aria-label="Attach file or image"
                  aria-expanded={attachMenuOpen}
                  title="Attach document or image"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all disabled:opacity-50"
                >
                  <Plus className="h-5 w-5" />
                </button>

                {attachMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attachment options"
                    className="absolute left-0 bottom-full mb-2 z-40 w-52 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] p-1.5 shadow-2xl"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        docInputRef.current?.click();
                      }}
                      className="flex w-full min-h-[42px] items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                    >
                      <FileText className="h-4 w-4 text-[#1F6FFF]" />
                      <span>Upload document</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        imageInputRef.current?.click();
                      }}
                      className="flex w-full min-h-[42px] items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                    >
                      <ImageIcon className="h-4 w-4 text-[#1F6FFF]" />
                      <span>Upload image</span>
                    </button>
                  </div>
                )}
              </div>

              {webResearchEnabled && (
                <button
                  type="button"
                  aria-pressed={webSearchToggle}
                  aria-label={`Web search ${webSearchToggle ? 'on' : 'off'}`}
                  onClick={onToggleWebSearch}
                  title="Toggle live web search"
                  className={`inline-flex h-10 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium whitespace-nowrap shrink-0 active:scale-[0.97] transition-all ${
                    webSearchToggle
                      ? 'border-[#1F6FFF] bg-[#1F6FFF]/14 text-[#1F6FFF]'
                      : 'border-[var(--zapp-border)] bg-transparent text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]'
                  }`}
                >
                  <Globe className="h-4 w-4 shrink-0" />
                  <span className="hidden xs:inline sm:inline">Search</span>
                </button>
              )}

              {activeModelLabel && onOpenModelSheet && (
                <button
                  type="button"
                  disabled={streaming}
                  onClick={onOpenModelSheet}
                  className="hidden sm:inline-flex h-10 items-center gap-1 rounded-full border border-[var(--zapp-border)] px-3 text-[12px] font-medium text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors truncate max-w-[180px]"
                >
                  <span className="truncate">{activeModelLabel}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {uploading && (
                <span className="text-[12px] text-[var(--zapp-text-muted)] pr-1">Uploading...</span>
              )}

              <button
                type="button"
                onClick={onToggleVoice}
                title={listening ? 'Stop voice dictation' : 'Voice dictation'}
                aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                aria-pressed={listening}
                className={`inline-flex h-10 min-w-[40px] items-center justify-center gap-1.5 rounded-full px-2.5 active:scale-95 transition-all ${
                  listening
                    ? 'bg-red-500/15 text-red-400'
                    : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]'
                }`}
              >
                {listening ? <MicOff className="h-4.5 w-4.5" /> : <Mic className="h-4.5 w-4.5" />}
                {listening && <span className="text-[12px] font-medium">Stop</span>}
              </button>

              {streaming ? (
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop generation"
                  title="Stop generation"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 active:scale-95 transition-all"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={onSend}
                  aria-label="Send message"
                  className={`inline-flex h-10 w-10 items-center justify-center rounded-full transition-all duration-150 ${
                    canSend
                      ? 'bg-[#1F6FFF] hover:bg-[#145ce0] text-white active:scale-95'
                      : 'bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-muted)] cursor-not-allowed'
                  }`}
                >
                  <ArrowUp className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>
        </div>

        <p className="text-center text-[11px] text-[var(--zapp-text-muted)] leading-tight">
          Zapp AI can make mistakes. Verify statutory, legal, and financial deadlines with official sources.
        </p>
      </div>

      {/* Pasted Content Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="relative w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--zapp-border)] px-4 py-3 bg-[var(--zapp-bg-canvas)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="h-4 w-4 text-[#1F6FFF] shrink-0" />
                <div className="min-w-0">
                  <h3 className="font-semibold text-sm text-[var(--zapp-text-primary)] truncate">
                    {previewItem.title}
                  </h3>
                  <p className="text-[11px] text-[var(--zapp-text-muted)] font-mono tabular-nums">
                    {previewItem.wordCount} words · {previewItem.lineCount} lines ·{' '}
                    {previewItem.charCount.toLocaleString()} characters
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyPreview}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-xs font-medium text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                >
                  {previewCopied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                      <span className="text-emerald-500">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 bg-zinc-50 dark:bg-black/40">
              <pre className="text-xs font-mono text-[var(--zapp-text-primary)] whitespace-pre-wrap break-all leading-relaxed select-text font-normal">
                {previewItem.content}
              </pre>
            </div>

            <div className="flex items-center justify-end border-t border-[var(--zapp-border)] px-4 py-2.5 bg-[var(--zapp-bg-canvas)]">
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] text-white px-4 py-1.5 text-xs font-medium transition-colors"
              >
                Close Preview
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
