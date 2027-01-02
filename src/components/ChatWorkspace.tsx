import {
  AlertTriangle,
  ArrowDown,
  ArrowUpRight,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  MessageSquare,
  Pencil,
  RotateCcw,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { api, ChatApiError, openChatStream } from '../lib/api';
import type {
  AgentDefinition,
  AgentWorkspace,
  AttachmentMeta,
  ChatMessage,
  Citation,
  ComplianceReminder,
  ConversationItem,
  CreditSummary,
  ExportFormat,
  KnowledgeMode,
  ModelPresetInfo,
  OrchestrationMode,
  OrchestrationRunSnapshot,
  PastedContentItem,
  PresetId,
  ProjectItem,
  ProjectTask,
  ProviderId,
  ResponseUIEnvelope,
  SafeUser,
  ToolDefinition,
} from '../types';
import { normalizeProviderResponseToUI } from '../../shared/response-ui';
import { AgentProgressPanel } from './AgentProgressPanel';
import { Composer, type SuggestionCardItem } from './Composer';
import { Header } from './Header';
import { MarkdownRenderer } from './MarkdownRenderer';
import { getShortModelLabel, ModelSheet, type PublicProfileChoice } from './ModelSheet';
import { ProjectTrackerPanel } from './ProjectTrackerPanel';
import { ResponseUIRenderer } from './ResponseUIRenderer';
import { WorkspaceSheet } from './WorkspaceSheet';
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
  recentConversations?: ConversationItem[];
  onSelectConversation?: (conv: ConversationItem) => void;
  onStartNewChat?: () => void;
  onRenameConversation?: (id: string, newTitle: string) => Promise<void>;
  activeProject: ProjectItem | null;
  activeTool: ToolDefinition | null;
  selectedPreset: PresetId;
  onChangePreset: (preset: PresetId) => void;
  externalModelSheetOpen?: boolean;
  onCloseExternalModelSheet?: () => void;
  workspaces: AgentWorkspace[];
  agents: AgentDefinition[];
  selectedWorkspaceId: string;
  selectedOrchestrationMode: OrchestrationMode;
  onChangeWorkspace: (workspace: AgentWorkspace) => void;
  onChangeOrchestrationMode: (mode: OrchestrationMode) => void;
  onRefreshWorkspaces: () => Promise<void>;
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

function formatRelativeDay(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
}

function formatAccessedDateSa(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-ZA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

const DEFAULT_PROMPT_STARTERS: SuggestionCardItem[] = [
  {
    title: 'Code & Architecture',
    subtitle: 'Debug, refactor, or design systems',
    tag: 'Developer',
    prompt: 'Review my backend API architecture and propose concrete reliability, caching, and TypeScript improvements.',
    preset: 'zapp-reason',
  },
  {
    title: 'SA Business & Tax',
    subtitle: 'CIPC, SARS VAT & CSD compliance',
    tag: 'Business',
    prompt:
      'Give me a concise step-by-step roadmap to register a (Pty) Ltd in South Africa, set up SARS tax compliance, and register on the National Treasury CSD.',
    preset: 'zapp-fast',
  },
  {
    title: 'Deep Research',
    subtitle: 'Live web synthesis with sources',
    tag: 'Research',
    prompt: 'Research current South African AI and data protection (POPIA) compliance guidance with verified official links.',
    preset: 'zapp-research',
  },
  {
    title: 'ZAR Budget & Quote',
    subtitle: 'Financial breakdown & KPI metrics',
    tag: 'Finance',
    prompt:
      'Build a 6-month ZAR startup expense breakdown chart and summary metrics for a 3-person South African service business, including 15% VAT estimates.',
    preset: 'zapp-fast',
  },
];

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function extractPastedContent(rawContent: string): {
  displayText: string;
  pastedItems: Array<{ id: string; title: string; content: string; lineCount: number; charCount: number }>;
} {
  const regex = /\[Pasted Content(?::\s*([^\]]+))?\]\n([\s\S]*?)\n\[End Pasted Content\]/g;
  let match: RegExpExecArray | null;
  const pastedItems: Array<{ id: string; title: string; content: string; lineCount: number; charCount: number }> = [];
  let idx = 0;

  while ((match = regex.exec(rawContent)) !== null) {
    idx++;
    const title = match[1]?.trim() || `Pasted text ${idx}`;
    const content = match[2];
    const lines = content.split('\n').length;
    pastedItems.push({
      id: `pasted-${idx}-${content.length}`,
      title,
      content,
      lineCount: lines,
      charCount: content.length,
    });
  }

  const displayText = rawContent.replace(regex, '').trim();
  return { displayText, pastedItems };
}

function PastedContentCard({
  item,
}: {
  item: { id: string; title: string; content: string; lineCount: number; charCount: number };
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(item.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const formattedSize =
    item.charCount > 1024 ? `${(item.charCount / 1024).toFixed(1)} KB` : `${item.charCount} chars`;

  return (
    <div className="w-full my-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden text-left">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(e) => e.key === 'Enter' && setExpanded(!expanded)}
        className="flex items-center justify-between gap-3 px-3 py-2 cursor-pointer hover:bg-[var(--zapp-bg-elevated)] transition-colors select-none"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <FileText className="h-4 w-4 text-[#1F6FFF] shrink-0" />
          <div className="min-w-0">
            <span className="block font-medium text-xs text-[var(--zapp-text-primary)] truncate">
              {item.title}
            </span>
            <p className="text-[11px] text-[var(--zapp-text-muted)] font-mono tabular-nums">
              {item.lineCount} lines · {formattedSize}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            title="Copy pasted content"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--zapp-text-muted)] hover:text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          <span className="inline-flex h-7 w-7 items-center justify-center text-[var(--zapp-text-muted)]">
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-[var(--zapp-border)] bg-zinc-50/80 dark:bg-black/40 p-3">
          <pre className="text-xs font-mono text-[var(--zapp-text-primary)] whitespace-pre-wrap break-all max-h-72 overflow-y-auto leading-relaxed select-text">
            {item.content}
          </pre>
        </div>
      )}
    </div>
  );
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
  recentConversations = [],
  onSelectConversation,
  onStartNewChat,
  onRenameConversation,
  activeProject,
  activeTool,
  selectedPreset,
  onChangePreset,
  externalModelSheetOpen = false,
  onCloseExternalModelSheet,
  workspaces,
  agents,
  selectedWorkspaceId,
  selectedOrchestrationMode,
  onChangeWorkspace,
  onChangeOrchestrationMode,
  onRefreshWorkspaces,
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
  const [pastedContents, setPastedContents] = useState<PastedContentItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const [streamingRun, setStreamingRun] = useState<OrchestrationRunSnapshot | null>(null);
  const [streamingMeta, setStreamingMeta] = useState<{
    preset: string;
    saDomains: string[];
    searchActive: boolean;
    knowledgeMode?: KnowledgeMode;
    complianceTriggers?: ComplianceReminder[];
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState('');
  const [errorAction, setErrorAction] = useState<{ code?: string; canUseBasicAlternative?: boolean } | null>(null);
  const [lastFailedAttempt, setLastFailedAttempt] = useState<{
    prompt: string;
    preset: PresetId;
    regenerate: boolean;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedMemId, setSavedMemId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');
  const [trackerOpen, setTrackerOpen] = useState(false);
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [openExportMenuId, setOpenExportMenuId] = useState<string | null>(null);
  const [exportingMsgId, setExportingMsgId] = useState<string | null>(null);
  const [exportSuccessMsgId, setExportSuccessMsgId] = useState<string | null>(null);
  const [workspaceSheetOpen, setWorkspaceSheetOpen] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [selectedPublicProfile, setSelectedPublicProfile] = useState<PublicProfileChoice>(() =>
    selectedPreset === 'zapp-reason'
      ? 'advanced'
      : selectedPreset === 'zapp-research'
      ? 'research'
      : 'instant'
  );
  const [adminProviderOverride, setAdminProviderOverride] = useState<ProviderId | null>(null);
  const [adminProviderLabel, setAdminProviderLabel] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const justCreatedConvIdRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBaseInputRef = useRef('');
  const objectUrlsRef = useRef<string[]>([]);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isModelSheetOpen = modelSheetOpen || externalModelSheetOpen;
  const closeModelSheet = () => {
    setModelSheetOpen(false);
    onCloseExternalModelSheet?.();
  };

  const activeScopeProjectId = activeProject?.id || activeConversation?.project_id || null;
  const activeScopeConversationId = activeConversation?.id || null;

  const refreshTasks = useCallback(async () => {
    try {
      const res = await api.getTasks({
        projectId: activeScopeProjectId,
        conversationId: activeScopeConversationId,
      });
      setTasks(res.tasks);
    } catch {
      // Non-fatal tracker refresh failure
    }
  }, [activeScopeProjectId, activeScopeConversationId]);

  useEffect(() => {
    let cancelled = false;
    api
      .getTasks({
        projectId: activeScopeProjectId,
        conversationId: activeScopeConversationId,
      })
      .then((res) => {
        if (!cancelled) setTasks(res.tasks);
      })
      .catch(() => {
        if (!cancelled) setTasks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScopeProjectId, activeScopeConversationId]);

  useEffect(() => {
    if (!openExportMenuId) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-export-menu-root]')) return;
      setOpenExportMenuId(null);
    };
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpenExportMenuId(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [openExportMenuId]);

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
    if (activeConversation) {
      const saved =
        activeConversation.research_enabled !== undefined
          ? Boolean(activeConversation.research_enabled)
          : activeConversation.preset === 'zapp-research';
      setWebSearchToggle(saved);
    } else {
      setWebSearchToggle(selectedPreset === 'zapp-research');
    }
  }, [activeConversation?.id, activeConversation?.research_enabled]);

  useEffect(() => {
    if (selectedPreset === 'zapp-research') {
      setWebSearchToggle(true);
    }
  }, [selectedPreset]);

  useEffect(() => {
    setEditingMsgId(null);
    setEditingMsgText('');
    if (!activeConversation) {
      setMessages([]);
      setShowScrollBottom(false);
      isAtBottomRef.current = true;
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
          isAtBottomRef.current = true;
          setShowScrollBottom(false);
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

  const handleScrollViewport = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 96;
    isAtBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom && messages.length > 0);
  };

  useEffect(() => {
    if (isAtBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
    }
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

  const handleSend = async (
    overridePrompt?: string,
    overridePreset?: PresetId,
    regenerate = false,
    isRetry = false,
    editMessageId?: string
  ) => {
    const rawText = (overridePrompt ?? input).trim();
    const activePasted = !overridePrompt && !regenerate && !isRetry && !editMessageId ? pastedContents : [];
    const pastedBlock =
      activePasted.length > 0
        ? activePasted
            .map((p) => `[Pasted Content: ${p.title}]\n${p.content}\n[End Pasted Content]`)
            .join('\n\n')
        : '';

    const combinedText = [rawText, pastedBlock].filter(Boolean).join('\n\n');
    const textToSend =
      combinedText ||
      (!regenerate && !isRetry && !editMessageId && attachments.length > 0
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

    const requestedPreset = overridePreset || selectedPreset;
    const requestedPresetInfo = presets.find((p) => p.preset_id === requestedPreset);
    const effectivePreset: PresetId =
      overridePreset && requestedPresetInfo && requestedPresetInfo.plan_allowed === false
        ? 'zapp-fast'
        : requestedPreset;
    const effectiveWebResearch = overridePreset
      ? effectivePreset === 'zapp-research' || webSearchToggle
      : webSearchToggle;
    if (effectivePreset === 'zapp-research' && !webSearchToggle) {
      setWebSearchToggle(true);
    }
    setErrorBanner('');
    setErrorAction(null);
    setLastFailedAttempt(null);
    isAtBottomRef.current = true;

    const activeAssistantId = `streaming-assistant-${Date.now()}`;
    const streamingPlaceholder: ChatMessage = {
      id: activeAssistantId,
      conversation_id: activeConversation?.id || 'pending',
      role: 'assistant',
      content: '',
      created_at: new Date().toISOString(),
    };

    if (editMessageId) {
      setEditingMsgId(null);
      setEditingMsgText('');
      setMessages((prev) => {
        const targetIdx = prev.findIndex((m) => m.id === editMessageId);
        if (targetIdx === -1) return [...prev, streamingPlaceholder];
        const kept = prev.slice(0, targetIdx + 1).map((m, idx) =>
          idx === targetIdx ? { ...m, content: textToSend } : m
        );
        return [...kept, streamingPlaceholder];
      });
    } else if (!regenerate && !isRetry) {
      const optimisticUserMsg: ChatMessage = {
        id: `temp-user-${Date.now()}`,
        conversation_id: activeConversation?.id || 'pending',
        role: 'user',
        content: textToSend,
        attachments: [...attachments],
        pasted_contents: activePasted.length > 0 ? [...activePasted] : undefined,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUserMsg, streamingPlaceholder]);
      if (!overridePrompt) {
        setInput('');
        setPastedContents([]);
      }
    } else {
      setMessages((prev) => {
        const base =
          prev.length > 0 && prev[prev.length - 1].role === 'assistant'
            ? prev.slice(0, -1)
            : prev;
        return [...base, streamingPlaceholder];
      });
    }

    const attachmentIdsToSend = editMessageId ? [] : attachments.map((a) => a.id);
    if (!regenerate && !isRetry && !editMessageId) setAttachments([]);

    setStreaming(true);
    setStreamingMessageId(activeAssistantId);
    setStreamingRun(null);
    setStreamingMeta(null);

    const controller = new AbortController();
    abortRef.current = controller;
    let resolvedConvId = activeConversation?.id || '';
    let accumulatedText = '';
    let doneCommitted = false;
    let latestStreamingRun: OrchestrationRunSnapshot | null = null;

    try {
      const stream = await openChatStream({
        conversationId: activeConversation?.id,
        message: isRetry ? '' : textToSend,
        preset: effectivePreset,
        preferredProvider: user.role === 'admin' ? adminProviderOverride : undefined,
        projectId: activeProject?.id || activeConversation?.project_id || null,
        toolId: activeTool?.id || activeConversation?.tool_id || null,
        attachmentIds: attachmentIdsToSend,
        webResearch: effectiveWebResearch,
        regenerate: regenerate || isRetry,
        editMessageId,
        workspaceId: selectedWorkspaceId,
        orchestrationMode: selectedOrchestrationMode,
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
          prev.map((m) => (m.id === activeAssistantId ? { ...m, content: m.content + delta } : m))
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

        const ORCHESTRATION_EVENTS = new Set([
          'task_created',
          'task_started',
          'planning_started',
          'plan_completed',
          'agent_assigned',
          'agent_started',
          'agent_progress',
          'agent_retrying',
          'agent_completed',
          'agent_failed',
          'review_started',
          'review_completed',
          'synthesis_started',
          'task_completed',
          'task_cancelled',
        ]);

        if (currentEvent === 'conversation' && payload.conversationId) {
          resolvedConvId = String(payload.conversationId);
          if (!activeConversation?.id) {
            justCreatedConvIdRef.current = resolvedConvId;
          }
        } else if (ORCHESTRATION_EVENTS.has(currentEvent) && payload.runId) {
          latestStreamingRun = payload as unknown as OrchestrationRunSnapshot;
          setStreamingRun(latestStreamingRun);
        } else if (currentEvent === 'meta') {
          setStreamingMeta({
            preset: String(payload.preset || ''),
            saDomains: Array.isArray(payload.saDomains) ? (payload.saDomains as string[]) : [],
            searchActive: Boolean(payload.searchActive),
            knowledgeMode: payload.knowledgeMode === 'live_data' ? 'live_data' : 'baseline_knowledge',
            complianceTriggers: Array.isArray(payload.complianceTriggers)
              ? (payload.complianceTriggers as ComplianceReminder[])
              : [],
          });
        } else if (currentEvent === 'delta' && typeof payload.text === 'string') {
          appendChunkToActiveMessage(payload.text);
        } else if (currentEvent === 'done') {
          doneCommitted = true;
          const done = payload as {
            messageId?: string;
            conversationId?: string;
            citations?: Citation[];
            knowledgeMode?: KnowledgeMode;
            complianceTriggers?: ComplianceReminder[];
            response_ui?: ResponseUIEnvelope | null;
            trackerUpdated?: boolean;
            trackerAction?: string;
            tasks?: ProjectTask[];
            latencyMs?: number;
            orchestrationRunId?: string;
            orchestrationRun?: OrchestrationRunSnapshot;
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
          if (Array.isArray(done.tasks)) {
            setTasks(done.tasks);
          }
          if (done.trackerUpdated && (done.trackerAction === 'added' || done.trackerAction === 'handoff')) {
            setTrackerOpen(true);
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
                    knowledge_mode: done.knowledgeMode || 'baseline_knowledge',
                    compliance_triggers: (done.complianceTriggers || []) as ComplianceReminder[],
                    orchestration_run_id: done.orchestrationRunId || null,
                    orchestration_run: done.orchestrationRun || latestStreamingRun || null,
                    response_ui: done.response_ui ?? null,
                    latency_ms: done.latencyMs,
                    feedback: 0,
                  }
                : m
            )
          );
          setStreamingMessageId(null);
          setStreamingRun(null);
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
        setMessages((prev) =>
          accumulatedText.trim()
            ? prev.map((m) =>
                m.id === activeAssistantId
                  ? {
                      ...m,
                      id: `partial-${Date.now()}`,
                      conversation_id: resolvedConvId,
                      orchestration_run: latestStreamingRun || null,
                    }
                  : m
              )
            : prev.filter((m) => m.id !== activeAssistantId)
        );
        setErrorBanner(
          accumulatedText.trim()
            ? 'Connection ended before the response finished. Partial text has been saved.'
            : 'Response stream ended before output arrived. Please try again.'
        );
        setStreamingMessageId(null);
        setStreamingRun(null);
        setStreamingMeta(null);
        setStreaming(false);
        abortRef.current = null;
        if (resolvedConvId) {
          if (!activeConversation?.id) justCreatedConvIdRef.current = resolvedConvId;
          await onConversationCreatedOrUpdated(resolvedConvId);
        }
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
                      orchestration_run: latestStreamingRun
                        ? { ...latestStreamingRun, status: 'cancelled' }
                        : null,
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
                m.id === activeAssistantId
                  ? { ...m, id: `failed-${Date.now()}`, orchestration_run: latestStreamingRun || null }
                  : m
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
      setStreamingRun(null);
      setStreamingMeta(null);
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

  const handleExportMessage = async (msgId: string, format: ExportFormat) => {
    if (
      msgId.startsWith('streaming-') ||
      msgId.startsWith('temp-') ||
      msgId.startsWith('aborted-') ||
      msgId.startsWith('failed-')
    ) {
      setErrorBanner('Wait for the response to finish generating before exporting.');
      setOpenExportMenuId(null);
      return;
    }
    setOpenExportMenuId(null);
    setExportingMsgId(msgId);
    setErrorBanner('');
    try {
      await api.exportArtifact({
        format,
        sourceType: 'message',
        messageId: msgId,
      });
      setExportSuccessMsgId(msgId);
      setTimeout(() => setExportSuccessMsgId(null), 2000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to export response.');
    } finally {
      setExportingMsgId(null);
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
        setVoiceNotice('Microphone permission was denied. Enable microphone access to dictate.');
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
  const openTaskCount = tasks.filter((t) => t.status !== 'done').length;
  const activeWorkspace = workspaces.find((w) => w.id === selectedWorkspaceId) || workspaces[0];

  const handleSelectPreset = (nextPreset: PresetId) => {
    onChangePreset(nextPreset);
    if (nextPreset === 'zapp-research') {
      setWebSearchToggle(true);
      if (activeConversation) {
        void api
          .updateConversation(activeConversation.id, { preset: nextPreset, research_enabled: true })
          .then(() => onConversationCreatedOrUpdated(activeConversation.id))
          .catch(() => {});
      }
    } else if (activeConversation) {
      void api
        .updateConversation(activeConversation.id, { preset: nextPreset })
        .then(() => onConversationCreatedOrUpdated(activeConversation.id))
        .catch(() => {});
    }
  };

  const activeSuggestions: SuggestionCardItem[] = useMemo(() => {
    if (activeTool) {
      return activeTool.suggestedInputs.slice(0, 4).map((s, idx) => ({
        title: `${activeTool.name} · ${idx + 1}`,
        subtitle: activeTool.category,
        tag: activeTool.visualCapabilities?.[0] || 'Workflow',
        prompt: s,
        preset: activeTool.recommendedPreset,
      }));
    }
    if (activeProject) {
      return [
        {
          title: 'Project Summary',
          subtitle: 'Review project files & status',
          tag: 'Project',
          prompt: `Summarize the current objectives, open tasks, and documents in project "${activeProject.name}".`,
          preset: 'zapp-fast',
        },
        {
          title: 'Action Plan',
          subtitle: 'Generate milestone checklist',
          tag: 'Plan',
          prompt: `Create an actionable milestone plan for "${activeProject.name}" with owners and realistic deadlines.`,
          preset: 'zapp-reason',
        },
        ...DEFAULT_PROMPT_STARTERS.slice(0, 2),
      ];
    }
    return DEFAULT_PROMPT_STARTERS;
  }, [activeTool, activeProject]);

  const homeRecentConversations = useMemo(
    () => recentConversations.filter((c) => !c.is_archived).slice(0, 4),
    [recentConversations]
  );

  const activeModelShortLabel = getShortModelLabel(selectedPreset, selectedPublicProfile);
  const fullComposerModelLabel =
    user.role === 'admin' && adminProviderOverride && adminProviderLabel
      ? `${activeModelShortLabel} · ${adminProviderLabel}`
      : activeModelShortLabel;

  return (
    <div className="flex h-full flex-1 min-w-0 overflow-hidden bg-[var(--zapp-bg-canvas)] text-[var(--zapp-text-primary)]">
      <div className="flex h-full flex-1 flex-col min-w-0 bg-[var(--zapp-bg-canvas)] relative">
        {/* Clean Minimalist Top Header */}
        <Header
          theme={theme}
          onToggleTheme={onToggleTheme}
          mobileMenuOpen={mobileMenuOpen}
          onOpenMobileMenu={onOpenMobileMenu}
          desktopSidebarCollapsed={desktopSidebarCollapsed}
          onExpandDesktopSidebar={onExpandDesktopSidebar}
          activeWorkspace={activeWorkspace}
          selectedPreset={selectedPreset}
          selectedProfile={selectedPublicProfile}
          selectedProviderOverride={user.role === 'admin' ? adminProviderOverride : null}
          selectedProviderLabel={user.role === 'admin' ? adminProviderLabel : null}
          showWorkspaceSelector={user.role === 'admin'}
          onOpenWorkspaceSheet={() => setWorkspaceSheetOpen(true)}
          onOpenModelSheet={() => setModelSheetOpen(true)}
          trackerOpen={trackerOpen}
          openTaskCount={openTaskCount}
          onToggleTracker={() => setTrackerOpen((v) => !v)}
          activeConversation={activeConversation}
          onRenameActiveConversation={
            activeConversation && onRenameConversation
              ? (newTitle) => onRenameConversation(activeConversation.id, newTitle)
              : undefined
          }
          onStartNewChat={onStartNewChat}
          activeProject={activeProject}
          activeTool={activeTool}
          disabled={streaming}
        />

        {/* Mode unavailable warning */}
        {activePresetInfo && !activePresetInfo.available && (
          <div className="border-b border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-2 text-[13px] text-amber-800 dark:text-amber-200">
            {activePresetInfo.display_name} is currently unavailable while AI service credentials are being configured by your administrator. Please switch modes or try again later.
          </div>
        )}

        {/* Usage Warning Thresholds */}
        {user.credits && user.credits.warningLevel !== 'none' && (
          <div
            className={`border-b px-4 py-2 text-[13px] flex flex-wrap items-center justify-between gap-2 ${
              user.credits.warningLevel === 'exhausted_100'
                ? 'border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/35 text-red-800 dark:text-red-200'
                : user.credits.warningLevel === 'warning_90'
                ? 'border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                : 'border-blue-200 dark:border-blue-900/50 bg-blue-50/70 dark:bg-blue-950/20 text-zinc-700 dark:text-zinc-300'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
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

        {/* Main Scroll Viewport */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScrollViewport}
          className="flex-1 overflow-y-auto px-3.5 sm:px-6 py-4 sm:py-6"
        >
          <div className="mx-auto max-w-3xl h-full">
            {loadingMessages ? (
              <div className="space-y-4 py-6">
                <div className="ml-auto h-12 w-2/3 rounded-2xl bg-[var(--zapp-bg-elevated)] animate-pulse" />
                <div className="h-28 rounded-2xl bg-[var(--zapp-bg-elevated)] animate-pulse" />
              </div>
            ) : isEmpty ? (
              /* Redesigned Minimalist ChatGPT-Caliber Home Screen */
              <div className="flex min-h-full flex-col justify-between py-2 sm:py-8 gap-6">
                <div className="my-auto space-y-6">
                  {/* Compact Brand Identity + Greeting */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-3">
                      <ZappLogo size={34} showWordmark={false} />
                      <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-tight text-[var(--zapp-text-primary)]">
                        {getTimeGreeting()}, {firstName}.
                      </h1>
                    </div>
                    <p className="text-[14px] sm:text-[15px] leading-relaxed text-[var(--zapp-text-secondary)] max-w-xl">
                      {activeProject
                        ? `Project: ${activeProject.name}${activeProject.description ? ` · ${activeProject.description}` : ''}`
                        : activeTool
                        ? `${activeTool.name} · ${activeTool.description}`
                        : user.role === 'admin' && activeWorkspace
                        ? `${activeWorkspace.name} · ${activeWorkspace.description}`
                        : 'What would you like to work on today?'}
                    </p>
                  </div>

                  {/* Compact Context-Aware Suggested Prompts Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" aria-label="Suggested prompts">
                    {activeSuggestions.map((item, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => void handleSend(item.prompt, item.preset)}
                        className="group flex flex-col justify-between rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-4 py-3 text-left hover:border-[#1F6FFF]/60 hover:bg-[var(--zapp-bg-elevated)]/60 active:scale-[0.99] transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--zapp-text-primary)] truncate">
                            {item.title}
                          </span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-[var(--zapp-text-muted)] group-hover:text-[#1F6FFF] shrink-0 transition-colors" />
                        </div>
                        <p className="mt-1 text-[12px] sm:text-[13px] text-[var(--zapp-text-secondary)] line-clamp-2 leading-snug">
                          {item.subtitle || item.prompt}
                        </p>
                      </button>
                    ))}
                  </div>

                  {/* Recent Conversations Quick Resume */}
                  {homeRecentConversations.length > 0 && onSelectConversation && !activeTool && (
                    <div className="space-y-2 pt-1">
                      <p className="text-[12px] font-medium text-[var(--zapp-text-muted)]">
                        Continue recent
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {homeRecentConversations.map((conv) => (
                          <button
                            key={conv.id}
                            type="button"
                            onClick={() => onSelectConversation(conv)}
                            className="flex min-h-[42px] items-center justify-between gap-2.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)]/70 px-3 py-2 text-left hover:border-[var(--zapp-border-strong)] hover:bg-[var(--zapp-bg-elevated)] transition-colors"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <MessageSquare className="h-3.5 w-3.5 text-[var(--zapp-text-muted)] shrink-0" />
                              <span className="truncate text-[13px] font-medium text-[var(--zapp-text-primary)]">
                                {conv.title}
                              </span>
                            </span>
                            <span className="text-[11px] text-[var(--zapp-text-muted)] tabular-nums shrink-0">
                              {formatRelativeDay(conv.updated_at || conv.created_at)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* Active Conversation Stream */
              <div className="space-y-6 pb-4">
                {messages.map((msg, idx) => {
                  const isUser = msg.role === 'user';
                  const isActiveStreamMsg = streaming && msg.id === streamingMessageId;
                  const isLastAssistant = !isUser && idx === messages.length - 1;
                  const isEditingThis = isUser && editingMsgId === msg.id;
                  const canEditUserMsg =
                    isUser &&
                    !streaming &&
                    !msg.id.startsWith('temp-') &&
                    Boolean(activeConversation?.id);
                  const ts = formatMessageTimestamp(msg.created_at);

                  return (
                    <div key={msg.id} className={`group flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                      {isUser ? (
                        <div className={`${isEditingThis ? 'w-full' : 'max-w-[92%] sm:max-w-[78%]'} flex flex-col items-end`}>
                          {isEditingThis ? (
                            <div className="w-full rounded-2xl border border-[#1F6FFF] bg-[var(--zapp-bg-surface)] p-3 space-y-2.5">
                              <textarea
                                autoFocus
                                rows={3}
                                value={editingMsgText}
                                onChange={(e) => setEditingMsgText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    setEditingMsgId(null);
                                    setEditingMsgText('');
                                  }
                                }}
                                aria-label="Edit message"
                                className="w-full resize-y bg-transparent text-[15px] leading-relaxed text-[var(--zapp-text-primary)] focus:outline-none"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(null);
                                    setEditingMsgText('');
                                  }}
                                  className="rounded-xl border border-[var(--zapp-border)] px-3 py-1.5 text-[12px] font-medium text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={!editingMsgText.trim()}
                                  onClick={() =>
                                    void handleSend(editingMsgText.trim(), selectedPreset, false, false, msg.id)
                                  }
                                  className="rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] disabled:opacity-50 px-3.5 py-1.5 text-[12px] font-semibold text-white transition-colors"
                                >
                                  Save & Resend
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="w-full rounded-2xl bg-[var(--zapp-bg-user-bubble)] px-4 py-2.5 text-[15px] leading-relaxed text-[var(--zapp-text-primary)]">
                                {msg.attachments && msg.attachments.length > 0 && (
                                  <div className="mb-2 flex flex-wrap gap-2 text-xs text-[var(--zapp-text-secondary)]">
                                    {msg.attachments.map((att) =>
                                      att.previewUrl ? (
                                        <div
                                          key={att.id}
                                          className="inline-flex items-center gap-2 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-1.5 pr-2.5"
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
                                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2 py-1"
                                        >
                                          <FileText className="h-3.5 w-3.5 text-[#1F6FFF]" />
                                          <span className="truncate max-w-[180px]">{att.filename}</span>
                                        </span>
                                      )
                                    )}
                                  </div>
                                )}
                                {(() => {
                                  const { displayText, pastedItems } = extractPastedContent(msg.content);
                                  return (
                                    <>
                                      {pastedItems.length > 0 && (
                                        <div className="mb-2 space-y-1.5">
                                          {pastedItems.map((item) => (
                                            <PastedContentCard key={item.id} item={item} />
                                          ))}
                                        </div>
                                      )}
                                      {displayText && <p className="whitespace-pre-wrap">{displayText}</p>}
                                    </>
                                  );
                                })()}
                              </div>

                              <div className="mt-1 flex items-center gap-1 px-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                {ts.short && (
                                  <time
                                    dateTime={msg.created_at}
                                    title={ts.full}
                                    className="text-[11px] tabular-nums text-[var(--zapp-text-muted)] mr-1"
                                  >
                                    {ts.short}
                                  </time>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleCopyMessage(msg.id, msg.content)}
                                  title="Copy prompt"
                                  aria-label="Copy prompt"
                                  className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]"
                                >
                                  {copiedId === msg.id ? (
                                    <Check className="h-3 w-3 text-emerald-500" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                                {canEditUserMsg && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingMsgId(msg.id);
                                      setEditingMsgText(msg.content);
                                    }}
                                    title="Edit and resend"
                                    aria-label="Edit message"
                                    className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]"
                                  >
                                    <Pencil className="h-3 w-3" />
                                    <span>Edit</span>
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      ) : (
                        <div className="w-full space-y-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--zapp-text-muted)]">
                            <ZappLogo size={20} showWordmark={false} />
                            <span className="font-display font-semibold text-[var(--zapp-text-primary)]">
                              Zapp AI
                            </span>
                            <span aria-hidden="true">·</span>
                            {(isActiveStreamMsg && streamingMeta
                              ? streamingMeta.knowledgeMode === 'live_data'
                              : msg.knowledge_mode === 'live_data') ? (
                              <span className="font-medium text-emerald-500">Live Data</span>
                            ) : (
                              <span>Baseline Knowledge</span>
                            )}
                            {isActiveStreamMsg && streamingMeta ? (
                              <>
                                {streamingMeta.searchActive && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-[#1F6FFF]">Web search active</span>
                                  </>
                                )}
                                {streamingMeta.saDomains.length > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>SA: {streamingMeta.saDomains[0]}</span>
                                  </>
                                )}
                              </>
                            ) : msg.latency_ms ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-[11px]">
                                  {(msg.latency_ms / 1000).toFixed(1)}s
                                </span>
                              </>
                            ) : null}
                            {ts.short && (
                              <>
                                <span aria-hidden="true">·</span>
                                <time dateTime={msg.created_at} title={ts.full} className="text-[11px] tabular-nums">
                                  {ts.short}
                                </time>
                              </>
                            )}
                          </div>

                          {user.role === 'admin' && (() => {
                            const runForTurn = isActiveStreamMsg ? streamingRun : msg.orchestration_run;
                            if (!runForTurn) return null;
                            return <AgentProgressPanel run={runForTurn} isStreaming={isActiveStreamMsg} />;
                          })()}

                          {isActiveStreamMsg && !msg.content ? (
                            <div className="flex items-center gap-2 text-sm text-[var(--zapp-text-secondary)] py-2 pl-7">
                              <span>
                                {streamingMeta?.searchActive
                                  ? 'Searching verified sources...'
                                  : user.role === 'admin'
                                  ? streamingRun?.steps.find((s) => s.status === 'in_progress')?.label ||
                                    'Thinking...'
                                  : 'Thinking...'}
                              </span>
                              <span
                                aria-hidden="true"
                                className="inline-block h-3.5 w-1.5 bg-[#1F6FFF] animate-pulse rounded-[1px]"
                              />
                            </div>
                          ) : (
                            (() => {
                              const prevUserMsg = [...messages.slice(0, idx)]
                                .reverse()
                                .find((m) => m.role === 'user');
                              const uiEnvelope =
                                !isActiveStreamMsg && msg.response_ui
                                  ? msg.response_ui
                                  : normalizeProviderResponseToUI({
                                      userMessage: prevUserMsg?.content || '',
                                      rawText: msg.content,
                                      attachments: prevUserMsg?.attachments,
                                      hasWebSearch: msg.knowledge_mode === 'live_data',
                                      isStreaming: isActiveStreamMsg,
                                    });
                              const addTasksHandler = async (
                                steps: Array<{ title: string; owner?: string; timeframe?: string }>
                              ) => {
                                for (const st of steps.slice(0, 8)) {
                                  if (!st.title?.trim()) continue;
                                  await api.createTask({
                                    projectId: activeScopeProjectId,
                                    conversationId: activeScopeConversationId || msg.conversation_id,
                                    title: st.timeframe ? `${st.title} (${st.timeframe})` : st.title,
                                    owner_label: st.owner || undefined,
                                  });
                                }
                                await refreshTasks();
                                setTrackerOpen(true);
                              };
                              return (
                                <div className="pl-0 sm:pl-7">
                                  {uiEnvelope.renderMarkdown && (
                                    <MarkdownRenderer
                                      content={uiEnvelope.cleanMarkdown}
                                      isStreaming={isActiveStreamMsg}
                                      onFollowUpPrompt={
                                        !streaming && isLastAssistant
                                          ? (followUp) => void handleSend(followUp)
                                          : undefined
                                      }
                                      onAddVisualTasks={addTasksHandler}
                                    />
                                  )}
                                  <ResponseUIRenderer
                                    envelope={uiEnvelope}
                                    messageId={msg.id}
                                    isStreaming={isActiveStreamMsg}
                                    onFollowUpPrompt={
                                      !streaming && isLastAssistant
                                        ? (followUp) => void handleSend(followUp)
                                        : undefined
                                    }
                                    onAddVisualTasks={addTasksHandler}
                                  />
                                  {isActiveStreamMsg && (
                                    <span
                                      aria-hidden="true"
                                      className="inline-block mt-1 h-4 w-2 align-middle bg-[#1F6FFF] animate-pulse rounded-[1px]"
                                    />
                                  )}
                                </div>
                              );
                            })()
                          )}

                          {msg.citations && msg.citations.length > 0 && (
                            <div className="mt-3 sm:ml-7 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                                <div className="flex items-center gap-2">
                                  <ShieldCheck className="h-4 w-4 text-emerald-500" />
                                  <p className="text-xs font-semibold text-[var(--zapp-text-primary)]">
                                    Sources ({msg.citations.length})
                                  </p>
                                </div>
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500">
                                  <Globe className="h-3 w-3" />
                                  Verified web findings
                                </span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {msg.citations.map((cite, cIdx) => {
                                  const safeHref = /^https?:\/\//i.test(cite.url || '') ? cite.url : null;
                                  const sourceLabel =
                                    cite.sourceName ||
                                    (() => {
                                      try {
                                        return new URL(cite.url).hostname.replace(/^www\./, '');
                                      } catch {
                                        return 'Verified Source';
                                      }
                                    })();
                                  const accessedDate = formatAccessedDateSa(cite.accessedAt);
                                  const titleText = cite.title || sourceLabel;

                                  return (
                                    <div
                                      key={`${cite.url}-${cIdx}`}
                                      className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/50 p-2.5 transition-colors hover:border-[#1F6FFF]/40"
                                    >
                                      <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0 flex-1">
                                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--zapp-text-muted)]">
                                            <span className="font-mono font-semibold text-[var(--zapp-text-primary)]">
                                              [{cIdx + 1}] {sourceLabel}
                                            </span>
                                            {cite.isOfficialSa && (
                                              <span className="text-[#1F6FFF] font-medium">Official SA</span>
                                            )}
                                            {(cite.publishedAt || accessedDate) && (
                                              <span className="font-mono tabular-nums">
                                                {cite.publishedAt || accessedDate}
                                              </span>
                                            )}
                                          </div>
                                          <h4 className="mt-1 text-xs font-medium text-[var(--zapp-text-primary)] line-clamp-2 leading-snug">
                                            {titleText}
                                          </h4>
                                        </div>
                                        {safeHref && (
                                          <a
                                            href={safeHref}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            title={`Open source: ${safeHref}`}
                                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:border-[#1F6FFF] hover:text-[#1F6FFF] transition-colors"
                                          >
                                            <ExternalLink className="h-3.5 w-3.5" />
                                          </a>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {!isActiveStreamMsg && (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5 sm:pl-7">
                              <button
                                type="button"
                                onClick={() => void handleCopyMessage(msg.id, msg.content)}
                                title="Copy response"
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
                              >
                                {copiedId === msg.id ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                                <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                              </button>

                              {isLastAssistant && !streaming && (
                                <button
                                  type="button"
                                  onClick={() => void handleSend('', selectedPreset, true)}
                                  title="Regenerate response"
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  <span>Regenerate</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => void handleFeedback(msg, 1)}
                                aria-label="Thumbs up"
                                className={`inline-flex items-center rounded-lg p-1.5 transition-colors ${
                                  msg.feedback === 1
                                    ? 'text-[#1F6FFF] bg-[#1F6FFF]/12'
                                    : 'text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]'
                                }`}
                              >
                                <ThumbsUp className="h-3.5 w-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() => void handleFeedback(msg, -1)}
                                aria-label="Thumbs down"
                                className={`inline-flex items-center rounded-lg p-1.5 transition-colors ${
                                  msg.feedback === -1
                                    ? 'text-red-500 bg-red-500/12'
                                    : 'text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]'
                                }`}
                              >
                                <ThumbsDown className="h-3.5 w-3.5" />
                              </button>

                              {memoryFeatureEnabled && user.memory_enabled && (
                                <button
                                  type="button"
                                  onClick={() => void handleSaveMemorySnippet(msg)}
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors"
                                >
                                  <BookmarkPlus className="h-3.5 w-3.5" />
                                  <span>{savedMemId === msg.id ? 'Saved' : 'Save'}</span>
                                </button>
                              )}

                              {!msg.id.startsWith('aborted-') &&
                                !msg.id.startsWith('failed-') &&
                                !msg.id.startsWith('temp-') && (
                                  <div className="relative" data-export-menu-root="true">
                                    <button
                                      type="button"
                                      disabled={exportingMsgId === msg.id}
                                      aria-expanded={openExportMenuId === msg.id}
                                      aria-haspopup="menu"
                                      onClick={() =>
                                        setOpenExportMenuId((prev) => (prev === msg.id ? null : msg.id))
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--zapp-text-muted)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)] transition-colors whitespace-nowrap shrink-0"
                                    >
                                      <Download className="h-3.5 w-3.5" />
                                      <span>
                                        {exportingMsgId === msg.id
                                          ? 'Exporting...'
                                          : exportSuccessMsgId === msg.id
                                          ? 'Exported'
                                          : 'Export'}
                                      </span>
                                      <ChevronDown className="h-3 w-3 opacity-70" />
                                    </button>

                                    {openExportMenuId === msg.id && (
                                      <div
                                        role="menu"
                                        aria-label="Export response format"
                                        className="absolute left-0 bottom-full mb-1 z-20 w-44 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] p-1 shadow-xl"
                                      >
                                        {(
                                          [
                                            { format: 'csv', label: 'CSV (ZAR & DD/MM/YYYY)' },
                                            { format: 'pdf', label: 'PDF (MCY Header)' },
                                            { format: 'json', label: 'JSON (Structured)' },
                                          ] as Array<{ format: ExportFormat; label: string }>
                                        ).map((opt) => (
                                          <button
                                            key={opt.format}
                                            type="button"
                                            role="menuitem"
                                            onClick={() => void handleExportMessage(msg.id, opt.format)}
                                            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]"
                                          >
                                            <span>{opt.label}</span>
                                            <span className="font-mono text-[10px] uppercase text-[var(--zapp-text-muted)]">
                                              {opt.format}
                                            </span>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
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

        {/* Floating Jump-to-Latest Button */}
        {showScrollBottom && (
          <div className="pointer-events-none absolute bottom-32 left-0 right-0 flex justify-center z-20">
            <button
              type="button"
              onClick={() => {
                isAtBottomRef.current = true;
                setShowScrollBottom(false);
                messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
              }}
              aria-label="Scroll to latest message"
              className="pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--zapp-border)] bg-[var(--zapp-bg-sheet)] text-[var(--zapp-text-primary)] shadow-lg hover:border-[#1F6FFF] transition-colors"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Composer */}
        <Composer
          input={input}
          onChangeInput={setInput}
          onKeyDown={handleKeyDown}
          textareaRef={textareaRef}
          listening={listening}
          onToggleVoice={toggleVoiceInput}
          webResearchEnabled={webResearchEnabled}
          webSearchToggle={webSearchToggle}
          onToggleWebSearch={() => {
            const next = !webSearchToggle;
            setWebSearchToggle(next);
            const shouldSwitchPreset = !next && selectedPreset === 'zapp-research';
            if (shouldSwitchPreset) {
              onChangePreset('zapp-fast');
            }
            if (activeConversation) {
              void api
                .updateConversation(activeConversation.id, {
                  research_enabled: next,
                  ...(shouldSwitchPreset ? { preset: 'zapp-fast' } : {}),
                })
                .then(() => onConversationCreatedOrUpdated(activeConversation.id))
                .catch(() => {});
            }
          }}
          uploading={uploading}
          streaming={streaming}
          onStop={handleStop}
          onSend={() => void handleSend()}
          attachments={attachments}
          onUploadFiles={(e, isImagePicker) => void handleUploadFiles(e, isImagePicker)}
          onRemoveAttachment={handleRemoveAttachment}
          pastedContents={pastedContents}
          onAddPastedContent={(item) => setPastedContents((prev) => [...prev, item])}
          onRemovePastedContent={(id) => setPastedContents((prev) => prev.filter((p) => p.id !== id))}
          errorBanner={errorBanner}
          errorAction={errorAction}
          selectedPreset={selectedPreset}
          activeModelLabel={fullComposerModelLabel}
          onOpenModelSheet={() => setModelSheetOpen(true)}
          onSwitchFast={() => {
            onChangePreset('zapp-fast');
            setErrorBanner('');
            setErrorAction(null);
          }}
          onOpenBilling={onOpenBilling}
          lastFailedAttempt={lastFailedAttempt}
          onRetry={() => {
            if (lastFailedAttempt) {
              void handleSend(
                lastFailedAttempt.prompt,
                lastFailedAttempt.preset,
                lastFailedAttempt.regenerate,
                true
              );
            }
          }}
          onDismissError={() => {
            setErrorBanner('');
            setErrorAction(null);
          }}
          voiceNotice={voiceNotice}
          onDismissVoiceNotice={() => setVoiceNotice('')}
        />
      </div>

      {user.role === 'admin' && (
        <WorkspaceSheet
          open={workspaceSheetOpen}
          onClose={() => setWorkspaceSheetOpen(false)}
          workspaces={workspaces}
          agents={agents}
          activeWorkspaceId={selectedWorkspaceId}
          activeMode={selectedOrchestrationMode}
          onSelectWorkspace={onChangeWorkspace}
          onSelectMode={onChangeOrchestrationMode}
          onWorkspacesChanged={onRefreshWorkspaces}
        />
      )}

      <ModelSheet
        open={isModelSheetOpen}
        onClose={closeModelSheet}
        presets={presets}
        selectedPreset={selectedPreset}
        selectedProfile={selectedPublicProfile}
        isAdmin={user.role === 'admin'}
        selectedProviderOverride={adminProviderOverride}
        onSelectProviderOverride={(providerId, label) => {
          setAdminProviderOverride(providerId);
          setAdminProviderLabel(label || null);
        }}
        onSelectPreset={(preset) => {
          setSelectedPublicProfile(
            preset === 'zapp-reason'
              ? 'advanced'
              : preset === 'zapp-research'
              ? 'research'
              : 'instant'
          );
          handleSelectPreset(preset);
        }}
        onSelectProfile={(profile, backingPreset) => {
          setSelectedPublicProfile(profile);
          handleSelectPreset(backingPreset);
        }}
        onOpenBilling={onOpenBilling}
      />

      <ProjectTrackerPanel
        open={trackerOpen}
        onClose={() => setTrackerOpen(false)}
        tasks={tasks}
        projectId={activeScopeProjectId}
        conversationId={activeScopeConversationId}
        onTasksChanged={refreshTasks}
        onInsertHandoffToChat={(md) => {
          setInput(md);
          setTimeout(() => textareaRef.current?.focus(), 50);
        }}
      />
    </div>
  );
}
