import {
  AlertTriangle,
  ArrowUp,
  BookmarkPlus,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  Menu,
  Mic,
  MicOff,
  Moon,
  PanelLeftOpen,
  Paperclip,
  RotateCcw,
  Square,
  Sun,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { api, ChatApiError, openChatStream } from '../lib/api';
import type {
  AttachmentMeta,
  ChatMessage,
  Citation,
  ConversationItem,
  CreditSummary,
  ModelPresetInfo,
  PresetId,
  ProjectItem,
  SafeUser,
  ToolDefinition,
} from '../types';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ZappLogo } from './ZappLogo';

interface ChatWorkspaceProps {
  user: SafeUser;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  mobileMenuOpen?: boolean;
  onOpenMobileMenu: () => void;
  desktopSidebarCollapsed: boolean;
  onExpandDesktopSidebar: () => void;
  presets: ModelPresetInfo[];
  webResearchEnabled: boolean;
  memoryFeatureEnabled: boolean;
  activeConversation: ConversationItem | null;
  activeProject: ProjectItem | null;
  activeTool: ToolDefinition | null;
  selectedPreset: PresetId;
  onChangePreset: (preset: PresetId) => void;
  draftPrompt: string;
  onClearDraftPrompt: () => void;
  onConversationCreatedOrUpdated: (conversationId: string) => Promise<void>;
  onSavedMemory: () => void;
  onOpenBilling: () => void;
  onCreditsUpdated: (credits: CreditSummary) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error?: string;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

function formatMessageTimestamp(iso?: string): { short: string; full: string } {
  if (!iso) return { short: '', full: '' };
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { short: '', full: '' };
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const short = isSameDay
    ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(date)
    : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);

  const full = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);

  return { short, full };
}

const SUGGESTED_PROMPTS: Array<{ title: string; subtitle: string; prompt: string; preset: PresetId }> = [
  {
    title: 'SA Business & CIPC Checklist',
    subtitle: 'Pty Ltd, SARS, CSD & B-BBEE steps',
    prompt:
      'Give me a practical step-by-step checklist to register a (Pty) Ltd in South Africa, set up SARS tax compliance, and register on the National Treasury CSD for government tenders.',
    preset: 'zapp-fast',
  },
  {
    title: 'Research SA Tender & Procurement Rules',
    subtitle: 'Live web search with source links',
    prompt:
      'What are the current South African National Treasury eTender registration requirements and PPPFA 80/20 preference point rules?',
    preset: 'zapp-research',
  },
  {
    title: 'Multilingual Community Notice',
    subtitle: 'English & isiZulu clear drafting',
    prompt:
      'Draft a clear, respectful notice in both English and isiZulu informing small business owners in Durban about a free Saturday digital skills workshop.',
    preset: 'zapp-fast',
  },
  {
    title: 'Architecture & Code Review',
    subtitle: 'Deep technical reasoning',
    prompt:
      'Design a secure multi-tenant PostgreSQL schema with Row Level Security for a South African SaaS invoicing platform supporting ZAR VAT at 15%.',
    preset: 'zapp-reason',
  },
];

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function ChatWorkspace({
  user,
  theme,
  onToggleTheme,
  mobileMenuOpen = false,
  onOpenMobileMenu,
  desktopSidebarCollapsed,
  onExpandDesktopSidebar,
  presets,
  webResearchEnabled,
  memoryFeatureEnabled,
  activeConversation,
  activeProject,
  activeTool,
  selectedPreset,
  onChangePreset,
  draftPrompt,
  onClearDraftPrompt,
  onConversationCreatedOrUpdated,
  onSavedMemory,
  onOpenBilling,
  onCreditsUpdated,
}: ChatWorkspaceProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState('');
  const [webSearchToggle, setWebSearchToggle] = useState(false);
  const [attachments, setAttachments] = useState<AttachmentMeta[]>([]);
  const [uploading, setUploading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const [streamingMeta, setStreamingMeta] = useState<{
    preset: string;
    saDomains: string[];
    searchActive: boolean;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState('');
  const [errorAction, setErrorAction] = useState<{ code?: string; canUseBasicAlternative?: boolean } | null>(null);
  const [lastFailedAttempt, setLastFailedAttempt] = useState<{ prompt: string; preset: PresetId; regenerate: boolean } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedMemId, setSavedMemId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const justCreatedConvIdRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBaseInputRef = useRef('');
  const objectUrlsRef = useRef<string[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      for (const url of objectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (draftPrompt) {
      setInput(draftPrompt);
      onClearDraftPrompt();
      setTimeout(() => textareaRef.current?.focus(), 50);
    }
  }, [draftPrompt, onClearDraftPrompt]);

  useEffect(() => {
    if (!activeConversation) {
      setMessages([]);
      return;
    }
    if (justCreatedConvIdRef.current === activeConversation.id) {
      justCreatedConvIdRef.current = null;
      return;
    }
    let cancelled = false;
    setLoadingMessages(true);
    setErrorBanner('');
    setLastFailedAttempt(null);
    api
      .getMessages(activeConversation.id)
      .then((res) => {
        if (!cancelled) {
          setMessages(res.messages as unknown as ChatMessage[]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to load messages.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConversation?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const activePresetInfo = presets.find((p) => p.preset_id === selectedPreset) || presets[0];

  const handleUploadFiles = async (e: ChangeEvent<HTMLInputElement>, isImagePicker: boolean) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploading(true);
    setErrorBanner('');
    try {
      for (const file of Array.from(files)) {
        const { document } = await api.uploadDocument(file, {
          projectId: activeProject?.id || activeConversation?.project_id || null,
          conversationId: activeConversation?.id || null,
        });
        let previewUrl: string | undefined;
        if (file.type.startsWith('image/') || document.mime_type.startsWith('image/')) {
          previewUrl = URL.createObjectURL(file);
          objectUrlsRef.current.push(previewUrl);
        }
        setAttachments((prev) => [
          ...prev,
          {
            id: document.id,
            filename: document.filename,
            mime_type: document.mime_type,
            size_bytes: document.size_bytes,
            summary: document.summary,
            previewUrl,
          },
        ]);
        if (isImagePicker || document.mime_type.startsWith('image/')) {
          onChangePreset('zapp-vision');
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleRemoveAttachment = (att: AttachmentMeta) => {
    if (att.previewUrl) {
      URL.revokeObjectURL(att.previewUrl);
      objectUrlsRef.current = objectUrlsRef.current.filter((u) => u !== att.previewUrl);
    }
    setAttachments((prev) => prev.filter((a) => a.id !== att.id));
  };

  const handleSend = async (overridePrompt?: string, overridePreset?: PresetId, regenerate = false, isRetry = false) => {
    const rawText = (overridePrompt ?? input).trim();
    const textToSend =
      rawText ||
      (!regenerate && !isRetry && attachments.length > 0
        ? attachments.some((a) => a.mime_type.startsWith('image/'))
          ? 'Analyze the attached image.'
          : 'Summarize the attached document.'
        : '');
    if (!textToSend && !regenerate) return;
    if (streaming) return;

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
    }

    const effectivePreset = overridePreset || selectedPreset;
    setErrorBanner('');
    setErrorAction(null);
    setLastFailedAttempt(null);

    const activeAssistantId = `streaming-assistant-${Date.now()}`;
    const streamingPlaceholder: ChatMessage = {
      id: activeAssistantId,
      conversation_id: activeConversation?.id || 'pending',
      role: 'assistant',
      content: '',
      created_at: new Date().toISOString(),
    };

    if (!regenerate && !isRetry) {
      const optimisticUserMsg: ChatMessage = {
        id: `temp-user-${Date.now()}`,
        conversation_id: activeConversation?.id || 'pending',
        role: 'user',
        content: textToSend,
        attachments: [...attachments],
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUserMsg, streamingPlaceholder]);
      if (!overridePrompt) setInput('');
    } else {
      setMessages((prev) => {
        const base =
          prev.length > 0 && prev[prev.length - 1].role === 'assistant'
            ? prev.slice(0, -1)
            : prev;
        return [...base, streamingPlaceholder];
      });
    }

    const attachmentIdsToSend = attachments.map((a) => a.id);
    if (!regenerate && !isRetry) setAttachments([]);

    setStreaming(true);
    setStreamingMessageId(activeAssistantId);
    setStreamingMeta(null);

    const controller = new AbortController();
    abortRef.current = controller;
    let resolvedConvId = activeConversation?.id || '';
    let accumulatedText = '';
    let doneCommitted = false;

    try {
      const stream = await openChatStream({
        conversationId: activeConversation?.id,
        message: isRetry ? '' : textToSend,
        preset: effectivePreset,
        projectId: activeProject?.id || activeConversation?.project_id || null,
        toolId: activeTool?.id || activeConversation?.tool_id || null,
        attachmentIds: attachmentIdsToSend,
        webResearch: webSearchToggle || effectivePreset === 'zapp-research',
        regenerate: regenerate || isRetry,
        signal: controller.signal,
      });

      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      let currentEvent = 'message';

      const onAbort = () => {
        reader.cancel().catch(() => {});
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });

      const appendChunkToActiveMessage = (delta: string) => {
        if (controller.signal.aborted || !delta) return;
        accumulatedText += delta;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === activeAssistantId
              ? { ...m, content: m.content + delta }
              : m
          )
        );
      };

      const processSseLine = async (rawLine: string) => {
        if (controller.signal.aborted) return;
        const line = rawLine.trimEnd();
        if (line === '') {
          currentEvent = 'message';
          return;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
          return;
        }
        if (!line.startsWith('data:')) return;

        const jsonStr = line.slice(5).trim();
        if (!jsonStr) return;

        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(jsonStr) as Record<string, unknown>;
        } catch {
          return;
        }

        if (currentEvent === 'conversation' && payload.conversationId) {
          resolvedConvId = String(payload.conversationId);
          if (!activeConversation?.id) {
            justCreatedConvIdRef.current = resolvedConvId;
          }
        } else if (currentEvent === 'meta') {
          setStreamingMeta({
            preset: String(payload.preset || ''),
            saDomains: Array.isArray(payload.saDomains) ? (payload.saDomains as string[]) : [],
            searchActive: Boolean(payload.searchActive),
          });
        } else if (currentEvent === 'delta' && typeof payload.text === 'string') {
          appendChunkToActiveMessage(payload.text);
        } else if (currentEvent === 'done') {
          doneCommitted = true;
          const done = payload as {
            messageId?: string;
            conversationId?: string;
            citations?: Citation[];
            latencyMs?: number;
            credits?: CreditSummary;
            memoriesUpdated?: boolean;
            personaUpdated?: boolean;
          };
          if (done.credits) {
            onCreditsUpdated(done.credits);
          }
          if (done.memoriesUpdated || done.personaUpdated) {
            onSavedMemory();
          }
          const finalConvId = done.conversationId || resolvedConvId;
          if (!activeConversation?.id && finalConvId) {
            justCreatedConvIdRef.current = finalConvId;
          }
          setMessages((prev) =>
            prev.map((m) =>
              m.id === activeAssistantId
                ? {
                    ...m,
                    id: done.messageId || `assistant-${Date.now()}`,
                    conversation_id: finalConvId,
                    citations: (done.citations || []) as Citation[],
                    latency_ms: done.latencyMs,
                    feedback: 0,
                  }
                : m
            )
          );
          setStreamingMessageId(null);
          setStreaming(false);
          abortRef.current = null;
          if (finalConvId) {
            await onConversationCreatedOrUpdated(finalConvId);
          }
        } else if (currentEvent === 'error') {
          throw new Error(String(payload.error || 'AI generation failed.'));
        }
      };

      try {
        while (true) {
          if (controller.signal.aborted) {
            throw new DOMException('Generation stopped by user.', 'AbortError');
          }
          const { done, value } = await reader.read();
          if (controller.signal.aborted) {
            throw new DOMException('Generation stopped by user.', 'AbortError');
          }
          if (done) {
            sseBuffer += decoder.decode();
            if (sseBuffer.trim()) {
              for (const trailing of sseBuffer.split('\n')) {
                if (controller.signal.aborted) break;
                await processSseLine(trailing);
              }
            }
            break;
          }

          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split('\n');
          sseBuffer = lines.pop() || '';

          for (const rawLine of lines) {
            if (controller.signal.aborted) {
              throw new DOMException('Generation stopped by user.', 'AbortError');
            }
            await processSseLine(rawLine);
          }
        }
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
      }

      if (!doneCommitted && !controller.signal.aborted) {
        setStreamingMessageId(null);
        setStreaming(false);
        abortRef.current = null;
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setMessages((prev) =>
          accumulatedText.trim()
            ? prev.map((m) =>
                m.id === activeAssistantId
                  ? {
                      ...m,
                      id: `aborted-${Date.now()}`,
                      conversation_id: resolvedConvId,
                      content: accumulatedText + '\n\n*(Generation stopped)*',
                    }
                  : m
              )
            : prev.filter((m) => m.id !== activeAssistantId)
        );
      } else {
        setMessages((prev) =>
          accumulatedText.trim()
            ? prev.map((m) =>
                m.id === activeAssistantId ? { ...m, id: `failed-${Date.now()}` } : m
              )
            : prev.filter((m) => m.id !== activeAssistantId)
        );
        if (err instanceof ChatApiError) {
          setErrorBanner(err.message);
          setErrorAction({ code: err.code, canUseBasicAlternative: err.canUseBasicAlternative });
          if (err.credits) {
            onCreditsUpdated(err.credits);
          }
          setLastFailedAttempt(
            err.code === 'INSUFFICIENT_CREDITS' || err.code === 'PLAN_RESTRICTED'
              ? null
              : { prompt: textToSend, preset: effectivePreset, regenerate }
          );
        } else {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to generate AI response.');
          setErrorAction(null);
          setLastFailedAttempt({ prompt: textToSend, preset: effectivePreset, regenerate });
        }
      }
      setStreamingMessageId(null);
      setStreaming(false);
      abortRef.current = null;
      if (resolvedConvId) {
        if (!activeConversation?.id) justCreatedConvIdRef.current = resolvedConvId;
        await onConversationCreatedOrUpdated(resolvedConvId);
      }
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleCopyMessage = async (msgId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(msgId);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleFeedback = async (msg: ChatMessage, val: 1 | -1) => {
    const nextVal = msg.feedback === val ? 0 : val;
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, feedback: nextVal } : m)));
    if (!msg.id.startsWith('temp-') && !msg.id.startsWith('aborted-')) {
      try {
        await api.submitFeedback(msg.id, nextVal);
      } catch {
        // ignore
      }
    }
  };

  const handleSaveMemorySnippet = async (msg: ChatMessage) => {
    const snippet = msg.content.replace(/\s+/g, ' ').trim().slice(0, 320);
    if (!snippet) return;
    try {
      await api.createMemory({
        content: snippet,
        category: 'saved-insight',
        sourceConversationId: activeConversation?.id || null,
      });
      setSavedMemId(msg.id);
      onSavedMemory();
      setTimeout(() => setSavedMemId(null), 2000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not save memory.');
    }
  };

  const toggleVoiceInput = () => {
    setVoiceNotice('');
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setVoiceNotice('Voice dictation is not supported in this browser. Try Chrome, Edge, or Android Chrome.');
      return;
    }

    const langMap: Record<string, string> = {
      en: 'en-ZA',
      af: 'af-ZA',
      zu: 'zu-ZA',
      xh: 'xh-ZA',
      st: 'st-ZA',
      tn: 'tn-ZA',
    };

    speechBaseInputRef.current = input.trimEnd();

    const rec = new SpeechRec();
    rec.lang = langMap[user.preferred_language] || 'en-ZA';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      let finalSegment = '';
      let interimSegment = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res?.[0]?.transcript || '';
        if (!transcript) continue;
        if (res.isFinal) {
          finalSegment += transcript;
        } else {
          interimSegment += transcript;
        }
      }
      const spoken = `${finalSegment}${interimSegment}`.trim();
      if (spoken) {
        const base = speechBaseInputRef.current;
        setInput(base ? `${base} ${spoken}` : spoken);
      }
    };
    rec.onerror = (event) => {
      setListening(false);
      if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
        setVoiceNotice('Microphone permission was denied. Enable microphone access in your browser settings to dictate.');
      } else if (event?.error !== 'aborted') {
        setVoiceNotice('Voice dictation stopped or could not hear audio.');
      }
    };
    rec.onend = () => {
      setListening(false);
    };

    try {
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      setVoiceNotice('Unable to start microphone voice input.');
    }
  };

  const firstName = user.full_name.split(' ')[0] || user.full_name;
  const isEmpty = messages.length === 0 && !streaming && !loadingMessages;

  return (
    <div className="flex h-full flex-1 flex-col min-w-0 bg-zinc-50 dark:bg-[#09090B]">
      {/* Single-Row Top Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 sm:gap-4 border-b border-zinc-200 dark:border-zinc-800/80 bg-white/80 dark:bg-[#09090B]/90 backdrop-blur px-2.5 sm:px-5">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
            className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
          >
            <Menu className="h-5 w-5" />
          </button>

          {desktopSidebarCollapsed && (
            <button
              type="button"
              onClick={onExpandDesktopSidebar}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          {/* Model Preset Selector */}
          <div className="flex items-center gap-2 min-w-0">
            <label htmlFor="zapp-model-preset" className="sr-only">
              Select AI preset
            </label>
            <select
              id="zapp-model-preset"
              value={selectedPreset}
              onChange={(e) => onChangePreset(e.target.value as PresetId)}
              className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#111114] px-2.5 sm:px-3 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 focus:border-blue-500 focus:outline-none max-w-[185px] sm:max-w-[280px] truncate"
            >
              {presets.map((p) => (
                <option key={p.preset_id} value={p.preset_id} disabled={!p.available}>
                  {p.display_name}{!p.available ? ' (Temporarily Unavailable)' : ''}
                </option>
              ))}
            </select>
          </div>

          {(activeProject || activeTool) && (
            <div className="hidden lg:flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 truncate">
              <span aria-hidden="true">/</span>
              <span className="truncate font-medium text-zinc-700 dark:text-zinc-300">
                {activeProject ? activeProject.name : activeTool?.name}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Mode unavailable warning */}
      {activePresetInfo && !activePresetInfo.available && (
        <div className="border-b border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-2 text-xs text-amber-800 dark:text-amber-200">
          {activePresetInfo.display_name} is currently unavailable while AI service credentials are being configured by your administrator. Please switch modes or try again later.
        </div>
      )}

      {/* Usage Warning Thresholds (75%, 90%, 100%) */}
      {user.credits && user.credits.warningLevel !== 'none' && (
        <div
          className={`border-b px-4 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
            user.credits.warningLevel === 'exhausted_100'
              ? 'border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/35 text-red-800 dark:text-red-200'
              : user.credits.warningLevel === 'warning_90'
              ? 'border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
              : 'border-blue-200 dark:border-blue-900/50 bg-blue-50/70 dark:bg-blue-950/20 text-zinc-700 dark:text-zinc-300'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              {user.credits.warningLevel === 'exhausted_100'
                ? 'Your available credits are exhausted. Upgrade your plan or purchase a credit top-up to continue.'
                : user.credits.warningLevel === 'warning_90'
                ? `Low credits: ${user.credits.totalRemaining.toLocaleString()} credits left (${user.credits.usagePercent}% of monthly allowance used).`
                : `${user.credits.usagePercent}% of monthly credits used (${user.credits.totalRemaining.toLocaleString()} credits remaining).`}
            </span>
          </span>
          <button
            type="button"
            onClick={onOpenBilling}
            className="font-semibold underline underline-offset-2 hover:opacity-80 shrink-0"
          >
            Plans & Top-Ups
          </button>
        </div>
      )}

      {/* Conversation Scroll Viewport */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-6">
        <div className="mx-auto max-w-3xl">
          {loadingMessages ? (
            <div className="space-y-4 py-8">
              <div className="h-14 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/50 animate-pulse" />
              <div className="h-28 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/50 animate-pulse" />
            </div>
          ) : isEmpty ? (
            <div className="py-6 sm:py-12">
              <div className="mb-8">
                <ZappLogo size={36} showWordmark={false} className="mb-4" />
                <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 text-balance">
                  {getTimeGreeting()}, {firstName}.
                </h1>
                <p className="mt-2 text-sm sm:text-base text-zinc-600 dark:text-zinc-400 max-w-xl">
                  {activeProject
                    ? `Workspace: ${activeProject.name}${activeProject.description ? ` — ${activeProject.description}` : ''}`
                    : activeTool
                    ? `${activeTool.name}: ${activeTool.description}`
                    : 'Independent AI workspace by Musa Connect Yield. Built for fast answers, deep reasoning, live web research, and South African context.'}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(activeTool
                  ? activeTool.suggestedInputs.map((s) => ({
                      title: activeTool.name,
                      subtitle: activeTool.category,
                      prompt: s,
                      preset: activeTool.recommendedPreset,
                    }))
                  : SUGGESTED_PROMPTS
                ).map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => void handleSend(item.prompt, item.preset)}
                    className="group rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4 text-left hover:border-blue-500/60 dark:hover:border-blue-500/50 transition-colors"
                  >
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                      {item.title}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {messages.map((msg, idx) => {
                const isUser = msg.role === 'user';
                const isActiveStreamMsg = streaming && msg.id === streamingMessageId;
                const isLastAssistant = !isUser && idx === messages.length - 1;
                const ts = formatMessageTimestamp(msg.created_at);
                return (
                  <div key={msg.id} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                    {isUser ? (
                      <div className="max-w-[92%] sm:max-w-[78%] flex flex-col items-end">
                        <div className="w-full rounded-2xl bg-zinc-200/80 dark:bg-zinc-800/90 px-4 py-3 text-[15px] leading-relaxed text-zinc-900 dark:text-zinc-100">
                          {msg.attachments && msg.attachments.length > 0 && (
                            <div className="mb-2 flex flex-wrap gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                              {msg.attachments.map((att) =>
                                att.previewUrl ? (
                                  <div
                                    key={att.id}
                                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white/80 dark:bg-zinc-900/90 p-1.5 pr-2.5"
                                  >
                                    <img
                                      src={att.previewUrl}
                                      alt={att.filename}
                                      className="h-10 w-10 rounded object-cover shrink-0"
                                    />
                                    <span className="truncate max-w-[150px]">{att.filename}</span>
                                  </div>
                                ) : (
                                  <span
                                    key={att.id}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 dark:border-zinc-700 bg-white/70 dark:bg-zinc-900/80 px-2 py-1"
                                  >
                                    <FileText className="h-3.5 w-3.5 text-blue-500" />
                                    <span className="truncate max-w-[180px]">{att.filename}</span>
                                  </span>
                                )
                              )}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap">{msg.content}</p>
                        </div>
                        {ts.short && (
                          <time
                            dateTime={msg.created_at}
                            title={ts.full}
                            className="mt-1 px-1 text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500"
                          >
                            {ts.short}
                          </time>
                        )}
                      </div>
                    ) : (
                      <div className="w-full space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span className="font-display font-semibold text-zinc-900 dark:text-zinc-100">Zapp AI</span>
                          {isActiveStreamMsg && streamingMeta ? (
                            <>
                              {streamingMeta.preset && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[11px]">{streamingMeta.preset}</span>
                                </>
                              )}
                              {streamingMeta.searchActive && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-blue-600 dark:text-blue-400">Web search active</span>
                                </>
                              )}
                              {streamingMeta.saDomains.length > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>SA Context: {streamingMeta.saDomains[0]}</span>
                                </>
                              )}
                            </>
                          ) : (
                            <>
                              {msg.latency_ms ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums text-[11px]">{(msg.latency_ms / 1000).toFixed(1)}s</span>
                                </>
                              ) : null}
                            </>
                          )}
                          {ts.short && (
                            <>
                              <span aria-hidden="true">·</span>
                              <time
                                dateTime={msg.created_at}
                                title={ts.full}
                                className="text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500"
                              >
                                {ts.short}
                              </time>
                            </>
                          )}
                        </div>

                        {isActiveStreamMsg && !msg.content ? (
                          <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 py-2">
                            <span>Thinking and preparing response</span>
                            <span
                              aria-hidden="true"
                              className="inline-block h-3.5 w-1.5 bg-blue-500 animate-pulse rounded-[1px]"
                            />
                          </div>
                        ) : (
                          <div>
                            <MarkdownRenderer content={msg.content} />
                            {isActiveStreamMsg && (
                              <span
                                aria-hidden="true"
                                className="inline-block mt-1 h-4 w-2 align-middle bg-blue-500 animate-pulse rounded-[1px]"
                              />
                            )}
                          </div>
                        )}

                        {msg.citations && msg.citations.length > 0 && (
                          <div className="mt-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-3">
                            <p className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-2">
                              Verified Web Sources ({msg.citations.length})
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                              {msg.citations.map((cite, cIdx) => {
                                const safeHref = /^https?:\/\//i.test(cite.url || '') ? cite.url : null;
                                if (!safeHref) {
                                  return (
                                    <span
                                      key={`${cite.url}-${cIdx}`}
                                      className="flex items-center justify-between gap-2 rounded-md border border-zinc-200/80 dark:border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-300"
                                    >
                                      <span className="truncate">{cite.title}</span>
                                    </span>
                                  );
                                }
                                return (
                                  <a
                                    key={`${cite.url}-${cIdx}`}
                                    href={safeHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center justify-between gap-2 rounded-md border border-zinc-200/80 dark:border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-300 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                                  >
                                    <span className="truncate">{cite.title}</span>
                                    <ExternalLink className="h-3 w-3 shrink-0 text-zinc-400" />
                                  </a>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {!isActiveStreamMsg && (
                          <div className="flex flex-wrap items-center gap-1 pt-1">
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg.id, msg.content)}
                              title="Copy response"
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                            >
                              {copiedId === msg.id ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                              <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                            </button>

                            {isLastAssistant && !streaming && (
                              <button
                                type="button"
                                onClick={() => void handleSend('', selectedPreset, true)}
                                title="Regenerate response"
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                <span>Regenerate</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => void handleFeedback(msg, 1)}
                              aria-label="Thumbs up"
                              className={`inline-flex items-center rounded-md p-1.5 transition-colors ${
                                msg.feedback === 1
                                  ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40'
                                  : 'text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800'
                              }`}
                            >
                              <ThumbsUp className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleFeedback(msg, -1)}
                              aria-label="Thumbs down"
                              className={`inline-flex items-center rounded-md p-1.5 transition-colors ${
                                msg.feedback === -1
                                  ? 'text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40'
                                  : 'text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800'
                              }`}
                            >
                              <ThumbsDown className="h-3.5 w-3.5" />
                            </button>

                            {memoryFeatureEnabled && user.memory_enabled && (
                              <button
                                type="button"
                                onClick={() => void handleSaveMemorySnippet(msg)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                              >
                                <BookmarkPlus className="h-3.5 w-3.5" />
                                <span>{savedMemId === msg.id ? 'Saved to memory' : 'Save memory'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Composer Footer */}
      <div className="shrink-0 border-t border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#09090B] px-3 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-3xl space-y-2">
          {errorBanner && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              <span className="flex-1 min-w-[200px]">{errorBanner}</span>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {(errorAction?.canUseBasicAlternative || errorAction?.code === 'PLAN_RESTRICTED') &&
                  selectedPreset !== 'zapp-fast' && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangePreset('zapp-fast');
                        setErrorBanner('');
                        setErrorAction(null);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-red-300 dark:border-red-800 px-2 py-1 font-medium hover:bg-red-100 dark:hover:bg-red-900/50"
                    >
                      <span>Switch to Zapp Fast</span>
                    </button>
                  )}
                {(errorAction?.code === 'INSUFFICIENT_CREDITS' || errorAction?.code === 'PLAN_RESTRICTED') && (
                  <button
                    type="button"
                    onClick={onOpenBilling}
                    className="inline-flex items-center gap-1 rounded bg-red-600 hover:bg-red-500 text-white px-2.5 py-1 font-medium transition-colors"
                  >
                    <span>Upgrade / Buy Top-Up</span>
                  </button>
                )}
                {lastFailedAttempt && !streaming && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleSend(
                        lastFailedAttempt.prompt,
                        lastFailedAttempt.preset,
                        lastFailedAttempt.regenerate,
                        true
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-red-300 dark:border-red-800 px-2 py-1 font-medium hover:bg-red-100 dark:hover:bg-red-900/50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Retry</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setErrorBanner('');
                    setErrorAction(null);
                  }}
                  aria-label="Dismiss error"
                  className="p-1"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {voiceNotice && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 px-3 py-2 text-xs text-zinc-700 dark:text-zinc-300">
              <span>{voiceNotice}</span>
              <button type="button" onClick={() => setVoiceNotice('')} aria-label="Dismiss notice">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachments.map((att) =>
                att.previewUrl ? (
                  <div
                    key={att.id}
                    className="relative inline-flex items-center gap-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#111114] p-1.5 pr-2.5 text-xs text-zinc-700 dark:text-zinc-200"
                  >
                    <img
                      src={att.previewUrl}
                      alt={att.filename}
                      className="h-12 w-12 rounded-md object-cover border border-zinc-200 dark:border-zinc-700 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="truncate max-w-[150px] font-medium">{att.filename}</p>
                      <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
                        {Math.max(1, Math.round(att.size_bytes / 1024))}KB · Image
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(att)}
                      aria-label={`Remove ${att.filename}`}
                      className="ml-1 rounded p-1 text-zinc-400 hover:text-red-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#111114] px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200"
                  >
                    <FileText className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                    <span className="truncate max-w-[180px]">{att.filename}</span>
                    <span className="text-zinc-400 font-mono tabular-nums">
                      {Math.max(1, Math.round(att.size_bytes / 1024))}KB
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(att)}
                      aria-label={`Remove ${att.filename}`}
                      className="text-zinc-400 hover:text-red-500"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )
              )}
            </div>
          )}

          <div className="rounded-xl border border-zinc-300 dark:border-zinc-800 bg-zinc-50 dark:bg-[#111114] p-2 focus-within:border-blue-500 transition-colors">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={listening ? 'Listening... speak now' : 'Message Zapp AI...'}
              className="w-full resize-none bg-transparent px-2.5 py-2 text-base sm:text-[15px] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none max-h-[180px]"
            />

            <div className="mt-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <input
                  ref={docInputRef}
                  type="file"
                  accept=".pdf,.docx,.txt,.csv,.md,.json"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleUploadFiles(e, false)}
                />
                <input
                  ref={imageInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleUploadFiles(e, true)}
                />

                <button
                  type="button"
                  disabled={uploading || streaming}
                  onClick={() => docInputRef.current?.click()}
                  title="Attach PDF, DOCX, TXT, or CSV"
                  aria-label="Attach document"
                  className="inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                >
                  <Paperclip className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  disabled={uploading || streaming}
                  onClick={() => imageInputRef.current?.click()}
                  title="Attach image for Zapp Vision"
                  aria-label="Attach image"
                  className="inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                >
                  <ImageIcon className="h-4 w-4" />
                </button>

                {webResearchEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !webSearchToggle;
                      setWebSearchToggle(next);
                      if (next && selectedPreset !== 'zapp-research') {
                        onChangePreset('zapp-research');
                      }
                    }}
                    title="Toggle web research grounding"
                    className={`inline-flex h-11 sm:h-9 items-center gap-1.5 rounded-lg px-3 sm:px-2.5 text-xs font-medium transition-colors ${
                      webSearchToggle || selectedPreset === 'zapp-research'
                        ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 border border-blue-500/30'
                        : 'text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    <Globe className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                    <span className="hidden sm:inline">Research</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  title={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                  aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                  aria-pressed={listening}
                  className={`inline-flex h-11 sm:h-10 items-center justify-center gap-1.5 rounded-lg px-2.5 transition-colors ${
                    listening
                      ? 'bg-red-500/15 text-red-500 animate-pulse'
                      : 'text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  {listening && <span className="text-xs font-medium">Listening</span>}
                </button>
              </div>

              <div className="flex items-center gap-2">
                {uploading && <span className="text-xs text-zinc-500">Uploading...</span>}
                {streaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    aria-label="Stop generation"
                    title="Stop generation"
                    className="inline-flex h-11 sm:h-10 items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3.5 text-xs font-medium text-white dark:text-zinc-900 hover:opacity-90 transition-opacity"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    <span>Stop generation</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={(!input.trim() && attachments.length === 0) || uploading}
                    onClick={() => void handleSend()}
                    aria-label="Send message"
                    className="inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white transition-colors"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <p className="text-center text-[11px] text-zinc-500 dark:text-zinc-500">
            Zapp AI by Musa Connect Yield · Verify statutory, legal, and tender deadlines with official sources.
          </p>
        </div>
      </div>
    </div>
  );
}
