import {
  ArrowUp,
  Check,
  Copy,
  Eye,
  FileText,
  Globe,
  Image as ImageIcon,
  Mic,
  MicOff,
  Paperclip,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent, type RefObject } from 'react';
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
  onSwitchFast: () => void;
  onOpenBilling: () => void;
  lastFailedAttempt: { prompt: string; preset: PresetId; regenerate: boolean } | null;
  onRetry: () => void;
  onDismissError: () => void;
  voiceNotice: string;
  onDismissVoiceNotice: () => void;
  isEmpty: boolean;
  suggestions: SuggestionCardItem[];
  onSelectSuggestion: (item: SuggestionCardItem) => void;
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
  onSwitchFast,
  onOpenBilling,
  lastFailedAttempt,
  onRetry,
  onDismissError,
  voiceNotice,
  onDismissVoiceNotice,
  isEmpty,
  suggestions,
  onSelectSuggestion,
}: ComposerProps) {
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [previewItem, setPreviewItem] = useState<PastedContentItem | null>(null);
  const [previewCopied, setPreviewCopied] = useState(false);

  const hasSendableContent = Boolean(input.trim() || attachments.length > 0 || pastedContents.length > 0);
  const canSend = hasSendableContent && !uploading && !streaming;

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = e.clipboardData.getData('text');
    if (!text) return;
    const lines = text.split('\n');
    const lineCount = lines.length;
    // Claude AI style: large paste (>= 350 chars or >= 6 lines) turns into Pasted Content chip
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
      if (onAddPastedContent) {
        onAddPastedContent(newItem);
      }
    }
  };

  const handleCopyPreview = () => {
    if (!previewItem) return;
    navigator.clipboard.writeText(previewItem.content);
    setPreviewCopied(true);
    setTimeout(() => setPreviewCopied(false), 2000);
  };

  return (
    <div className="shrink-0 border-t border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-3xl space-y-2.5">
        {/* Error Banner */}
        {errorBanner && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-400/50 bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-400">
            <span className="flex-1 min-w-[200px]">{errorBanner}</span>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {(errorAction?.canUseBasicAlternative || errorAction?.code === 'PLAN_RESTRICTED') &&
                selectedPreset !== 'zapp-fast' && (
                  <button
                    type="button"
                    onClick={onSwitchFast}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-400/50 px-2.5 py-1 font-medium hover:bg-red-500/15"
                  >
                    <span>Switch to Fast</span>
                  </button>
                )}
              {(errorAction?.code === 'INSUFFICIENT_CREDITS' || errorAction?.code === 'PLAN_RESTRICTED') && (
                <button
                  type="button"
                  onClick={onOpenBilling}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-red-600 hover:bg-red-500 text-white px-3 py-1 font-medium transition-colors"
                >
                  <span>Upgrade / Top-Up</span>
                </button>
              )}
              {lastFailedAttempt && !streaming && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-400/50 px-2.5 py-1 font-medium hover:bg-red-500/15"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-red-500/15"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Voice Notice */}
        {voiceNotice && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3.5 py-2.5 text-[13px] text-[var(--zapp-text-primary)]">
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

        {/* Horizontal Swipe Suggestion Carousel above Composer (3 lines max per card) */}
        {isEmpty && suggestions.length > 0 && !errorBanner && (
          <div
            aria-label="Suggested prompts"
            className="flex gap-3 overflow-x-auto snap-x snap-mandatory no-scrollbar pb-1 -mx-1 px-1"
          >
            {suggestions.map((item, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onSelectSuggestion(item)}
                className="w-[240px] sm:w-[256px] shrink-0 snap-start rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3.5 text-left hover:border-[#1F6FFF]/60 active:scale-[0.98] transition-all duration-150"
              >
                <p className="text-[14px] font-semibold text-[var(--zapp-text-primary)] truncate">
                  {item.title}
                </p>
                <p className="mt-1 text-[13px] leading-snug text-[var(--zapp-text-secondary)] line-clamp-2">
                  {item.prompt}
                </p>
              </button>
            ))}
          </div>
        )}

        {/* Attachments Preview */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((att) =>
              att.previewUrl ? (
                <div
                  key={att.id}
                  className="relative inline-flex items-center gap-2.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-1.5 pr-2 text-[13px] text-[var(--zapp-text-primary)]"
                >
                  <img
                    src={att.previewUrl}
                    alt={att.filename}
                    className="h-11 w-11 rounded-lg object-cover border border-[var(--zapp-border)] shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="truncate max-w-[140px] font-medium">{att.filename}</p>
                    <p className="text-[12px] text-[var(--zapp-text-muted)] font-mono tabular-nums">
                      {Math.max(1, Math.round(att.size_bytes / 1024))}KB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att)}
                    aria-label={`Remove ${att.filename}`}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-red-500 hover:bg-[var(--zapp-bg-elevated)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] pl-3 pr-1.5 py-1.5 text-[13px] text-[var(--zapp-text-primary)]"
                >
                  <FileText className="h-4 w-4 text-[#1F6FFF] shrink-0" />
                  <span className="truncate max-w-[160px]">{att.filename}</span>
                  <span className="text-[var(--zapp-text-muted)] font-mono tabular-nums text-[12px]">
                    {Math.max(1, Math.round(att.size_bytes / 1024))}KB
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att)}
                    aria-label={`Remove ${att.filename}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--zapp-text-muted)] hover:text-red-500"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )
            )}
          </div>
        )}

        {/* Pasted Content Chips (Claude AI Style) */}
        {pastedContents.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {pastedContents.map((item) => (
              <div
                key={item.id}
                className="group inline-flex items-center gap-2 rounded-xl border border-blue-500/30 bg-blue-500/10 dark:bg-blue-500/15 pl-3 pr-1.5 py-1.5 text-[13px] text-zinc-900 dark:text-zinc-100 shadow-2xs hover:border-blue-500/50 transition-all"
              >
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  className="flex items-center gap-2 min-w-0 cursor-pointer text-left focus:outline-none"
                  title="Click to view full pasted content"
                >
                  <div className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-500/20 text-blue-600 dark:text-blue-400 shrink-0">
                    <FileText className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 max-w-[190px] sm:max-w-[260px]">
                    <p className="truncate font-medium text-blue-950 dark:text-blue-200 text-xs sm:text-[13px]">
                      {item.title}
                    </p>
                    <p className="text-[11px] text-blue-700/80 dark:text-blue-300/80 font-mono tabular-nums">
                      {item.wordCount} words · {item.lineCount} lines · {item.charCount > 1024 ? `${(item.charCount / 1024).toFixed(1)}KB` : `${item.charCount}B`}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300">
                    <Eye className="h-3 w-3" /> View
                  </span>
                </button>
                {onRemovePastedContent && (
                  <button
                    type="button"
                    onClick={() => onRemovePastedContent(item.id)}
                    aria-label={`Remove ${item.title}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:text-red-500 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Composer Card */}
        <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-2 focus-within:border-[#1F6FFF] transition-colors">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => onChangeInput(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={handlePaste}
            placeholder={listening ? 'Listening... speak now' : 'Message Zapp AI...'}
            aria-label="Message input"
            className="w-full resize-none bg-transparent px-3 py-2 text-[15px] leading-relaxed text-[var(--zapp-text-primary)] placeholder:text-[var(--zapp-text-muted)] focus:outline-none max-h-[180px]"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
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

              <button
                type="button"
                disabled={uploading || streaming}
                onClick={() => docInputRef.current?.click()}
                title="Attach PDF, DOCX, TXT, or CSV"
                aria-label="Attach document"
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all"
              >
                <Paperclip className="h-5 w-5" />
              </button>

              <button
                type="button"
                disabled={uploading || streaming}
                onClick={() => imageInputRef.current?.click()}
                title="Attach image for Zapp Vision"
                aria-label="Attach image"
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] active:scale-95 transition-all"
              >
                <ImageIcon className="h-5 w-5" />
              </button>

              {webResearchEnabled && (
                <button
                  type="button"
                  aria-pressed={webSearchToggle}
                  aria-label={`Web search ${webSearchToggle ? 'on' : 'off'}`}
                  onClick={onToggleWebSearch}
                  title="Toggle live web search"
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 py-2 text-[13px] font-medium whitespace-nowrap shrink-0 active:scale-[0.97] transition-all ${
                    webSearchToggle
                      ? 'border-[#1F6FFF] bg-[#1F6FFF] text-white shadow-xs'
                      : 'border-[var(--zapp-border-strong)] bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-primary)] hover:border-[#1F6FFF]/60'
                  }`}
                >
                  <Globe className="h-4 w-4 shrink-0" />
                  <span>{webSearchToggle ? 'Web: On' : 'Web: Off'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onToggleVoice}
                title={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                aria-pressed={listening}
                className={`inline-flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 active:scale-95 transition-all ${
                  listening
                    ? 'bg-red-500/15 text-red-400'
                    : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]'
                }`}
              >
                {listening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
                {listening && <span className="text-[13px] font-medium">Listening</span>}
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {uploading && (
                <span className="text-[13px] text-[var(--zapp-text-secondary)]">Uploading...</span>
              )}
              {streaming ? (
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop generation"
                  title="Stop generation"
                  className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 px-3.5 text-[13px] font-semibold text-white dark:text-zinc-900 hover:opacity-90 active:scale-95 transition-all"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={onSend}
                  aria-label="Send message"
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-xl transition-all duration-150 ${
                    canSend
                      ? 'bg-[#1F6FFF] hover:bg-[#145ce0] text-white shadow-xs active:scale-95'
                      : 'border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-muted)] cursor-not-allowed'
                  }`}
                >
                  <ArrowUp className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>
        </div>

        <p className="text-center text-[12px] text-[var(--zapp-text-muted)]">
          Zapp AI by Musa Connect Yield · Verify statutory, legal, and tender deadlines with official sources.
        </p>
      </div>

      {/* Pasted Content Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="relative w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--zapp-border)] px-4 py-3 bg-[var(--zapp-bg-canvas)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/15 text-blue-600 dark:text-blue-400">
                  <FileText className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-semibold text-sm text-[var(--zapp-text-primary)] truncate">
                    {previewItem.title}
                  </h3>
                  <p className="text-[11px] text-[var(--zapp-text-muted)] font-mono tabular-nums">
                    {previewItem.wordCount} words · {previewItem.lineCount} lines · {previewItem.charCount.toLocaleString()} characters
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
