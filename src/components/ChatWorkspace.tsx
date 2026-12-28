import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  RotateCcw,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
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
  SafeUser,
  ToolDefinition,
} from '../types';
import { AgentProgressPanel } from './AgentProgressPanel';
import { Composer, type SuggestionCardItem } from './Composer';
import { Header } from './Header';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ModelSheet, type PublicProfileChoice } from './ModelSheet';
import { ProjectTrackerPanel } from './ProjectTrackerPanel';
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
  activeProject: ProjectItem | null;
  activeTool: ToolDefinition | null;
  selectedPreset: PresetId;
  onChangePreset: (preset: PresetId) => void;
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

const SUGGESTED_PROMPTS: Array<{
  title: string;
  subtitle: string;
  tag: string;
  prompt: string;
  preset: PresetId;
}> = [
  {
    title: 'SA Business & CIPC Roadmap',
    subtitle: 'Visual step-by-step launch timeline',
    tag: 'Timeline',
    prompt:
      'Give me a practical visual roadmap with steps and timeframes to register a (Pty) Ltd in South Africa, set up SARS tax compliance, and register on the National Treasury CSD.',
    preset: 'zapp-fast',
  },
  {
    title: 'ZAR Budget & Client Quote Chart',
    subtitle: 'Interactive chart + 15% VAT KPIs',
    tag: 'Chart + KPIs',
    prompt:
      'Build a 6-month ZAR startup expense breakdown chart and summary metrics for a 3-person South African service business, including 15% VAT estimates.',
    preset: 'zapp-fast',
  },
  {
    title: 'SA Tender & PPPFA Compliance',
    subtitle: 'CSD, SBD forms & 80/20 scorecard',
    tag: 'Compliance',
    prompt:
      'Compare 80/20 vs 90/10 PPPFA preference point rules and show a visual checklist of required documents for South African National Treasury eTenders.',
    preset: 'zapp-research',
  },
  {
    title: 'Interactive Study Flashcards & Quiz',
    subtitle: 'Flip cards + instant self-test',
    tag: 'Interactive',
    prompt:
      'Teach me the key differences between South African BCEA leave rules and LRA dismissal procedures using interactive flashcards and a quick 3-question quiz.',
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
    item.charCount > 1024
      ? `${(item.charCount / 1024).toFixed(1)} KB`
      : `${item.charCount} chars`;

  return (
    <div className="w-full my-2 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white/95 dark:bg-zinc-900/95 shadow-2xs overflow-hidden transition-all text-left">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(e) => e.key === 'Enter' && setExpanded(!expanded)}
        className="flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-zinc-100/70 dark:hover:bg-zinc-800/60 transition-colors select-none"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0">
            <FileText className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-xs sm:text-[13px] text-zinc-900 dark:text-zinc-100 truncate">
                {item.title}
              </span>
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                Pasted text
              </span>
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
              {item.lineCount} lines · {formattedSize}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            title="Copy pasted content"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          <div className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 dark:text-zinc-400">
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-black/50 p-3">
          <pre className="text-xs font-mono text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-all max-h-72 overflow-y-auto leading-relaxed select-text p-1">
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
  activeProject,
  activeTool,
  selectedPreset,
  onChangePreset,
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
  const [lastFailedAttempt, setLastFailedAttempt] = useState<{ prompt: string; preset: PresetId; regenerate: boolean } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedMemId, setSavedMemId] = useState<string | null>(null);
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

  const abortRef = useRef<AbortController | null>(null);
  const justCreatedConvIdRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBaseInputRef = useRef('');
  const objectUrlsRef = useRef<string[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
    const activePasted = !overridePrompt && !regenerate && !isRetry ? pastedContents : [];
    const pastedBlock =
      activePasted.length > 0
        ? activePasted
            .map((p) => `[Pasted Content: ${p.title}]\n${p.content}\n[End Pasted Content]`)
            .join('\n\n')
        : '';

    const combinedText = [rawText, pastedBlock].filter(Boolean).join('\n\n');
    const textToSend =
      combinedText ||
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

    const requestedPreset = overridePreset || selectedPreset;
    const requestedPresetInfo = presets.find((p) => p.preset_id === requestedPreset);
    // For one-click suggested prompts/cards, automatically fall back to zapp-fast if the preset requires an upgrade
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

    const attachmentIdsToSend = attachments.map((a) => a.id);
    if (!regenerate && !isRetry) setAttachments([]);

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
        projectId: activeProject?.id || activeConversation?.project_id || null,
        toolId: activeTool?.id || activeConversation?.tool_id || null,
        attachmentIds: attachmentIdsToSend,
        webResearch: effectiveWebResearch,
        regenerate: regenerate || isRetry,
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
            knowledgeMode:
              payload.knowledgeMode === 'live_data' ? 'live_data' : 'baseline_knowledge',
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
          if (
            done.trackerUpdated &&
            (done.trackerAction === 'added' || done.trackerAction === 'handoff')
          ) {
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
  const openTaskCount = tasks.filter((t) => t.status !== 'done').length;
  const activeWorkspace =
    workspaces.find((w) => w.id === selectedWorkspaceId) || workspaces[0];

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

  const activeSuggestions: SuggestionCardItem[] = activeTool
    ? activeTool.suggestedInputs.map((s) => ({
        title: activeTool.name,
        subtitle: activeTool.category,
        tag: activeTool.visualCapabilities?.[0] || 'Workflow',
        prompt: s,
        preset: activeTool.recommendedPreset,
      }))
    : SUGGESTED_PROMPTS;

  return (
    <div className="flex h-full flex-1 min-w-0 overflow-hidden bg-[var(--zapp-bg-canvas)] text-[var(--zapp-text-primary)]">
    <div className="flex h-full flex-1 flex-col min-w-0 bg-[var(--zapp-bg-canvas)]">
      {/* Mobile-First 4-Slot Top Header */}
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
        showWorkspaceSelector={user.role === 'admin'}
        onOpenWorkspaceSheet={() => setWorkspaceSheetOpen(true)}
        onOpenModelSheet={() => setModelSheetOpen(true)}
        trackerOpen={trackerOpen}
        openTaskCount={openTaskCount}
        onToggleTracker={() => setTrackerOpen((v) => !v)}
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

      {/* Usage Warning Thresholds (75%, 90%, 100%) */}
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

      {/* Conversation Scroll Viewport */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="mx-auto max-w-3xl h-full">
          {loadingMessages ? (
            <div className="space-y-4 py-8">
              <div className="h-14 rounded-xl bg-[var(--zapp-bg-elevated)] animate-pulse" />
              <div className="h-28 rounded-xl bg-[var(--zapp-bg-elevated)] animate-pulse" />
            </div>
          ) : isEmpty ? (
            <div className="flex h-full flex-col justify-center py-6 sm:py-12">
              <ZappLogo size={38} showWordmark={false} className="mb-4" />
              <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--zapp-text-primary)] text-balance">
                {getTimeGreeting()}, {firstName}.
              </h1>
              <p className="mt-2 text-[15px] leading-relaxed text-[var(--zapp-text-secondary)] max-w-xl">
                {activeProject
                  ? `Project: ${activeProject.name}${activeProject.description ? ` — ${activeProject.description}` : ''}`
                  : activeTool
                  ? `${activeTool.name}: ${activeTool.description}`
                  : activeWorkspace
                  ? `${activeWorkspace.name} · ${activeWorkspace.description}`
                  : 'Independent AI workspace by Musa Connect Yield. Built for fast answers, deep reasoning, live web research, and South African context.'}
              </p>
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
                          <span aria-hidden="true">·</span>
                          {(isActiveStreamMsg && streamingMeta
                            ? streamingMeta.knowledgeMode === 'live_data'
                            : msg.knowledge_mode === 'live_data') ? (
                            <span className="font-medium text-emerald-600 dark:text-emerald-400">Live Data</span>
                          ) : (
                            <span className="text-zinc-500 dark:text-zinc-400">Baseline Knowledge</span>
                          )}
                          {isActiveStreamMsg && streamingMeta ? (
                            <>
                              {streamingMeta.preset && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[11px]">
                                    {selectedPublicProfile === 'developer'
                                      ? 'Zapp Developer'
                                      : streamingMeta.preset === 'zapp-reason'
                                      ? 'Zapp Advanced'
                                      : streamingMeta.preset === 'zapp-research'
                                      ? 'Zapp Research'
                                      : 'Zapp Instant'}
                                  </span>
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

                        {user.role === 'admin' && (() => {
                          const runForTurn = isActiveStreamMsg ? streamingRun : msg.orchestration_run;
                          if (!runForTurn) return null;
                          return <AgentProgressPanel run={runForTurn} isStreaming={isActiveStreamMsg} />;
                        })()}

                        {isActiveStreamMsg && !msg.content ? (
                          <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 py-2">
                            <span>
                              {streamingMeta?.searchActive
                                ? 'Searching verified sources and building response'
                                : user.role === 'admin'
                                ? streamingRun?.steps.find((s) => s.status === 'in_progress')?.label ||
                                  'Thinking and structuring response'
                                : 'Thinking and structuring response'}
                            </span>
                            <span
                              aria-hidden="true"
                              className="inline-block h-3.5 w-1.5 bg-blue-500 animate-pulse rounded-[1px]"
                            />
                          </div>
                        ) : (
                          <div>
                            <MarkdownRenderer
                              content={msg.content}
                              isStreaming={isActiveStreamMsg}
                              onFollowUpPrompt={
                                !streaming && isLastAssistant
                                  ? (followUp) => void handleSend(followUp)
                                  : undefined
                              }
                              onAddVisualTasks={async (steps) => {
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
                              }}
                            />
                            {isActiveStreamMsg && (
                              <span
                                aria-hidden="true"
                                className="inline-block mt-1 h-4 w-2 align-middle bg-blue-500 animate-pulse rounded-[1px]"
                              />
                            )}
                          </div>
                        )}

                        {msg.citations && msg.citations.length > 0 && (
                          <div className="mt-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#111114] p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                </span>
                                <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                                  Verified Web Findings ({msg.citations.length})
                                </p>
                              </div>
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                                <Globe className="h-3 w-3" />
                                Live Verified Sources
                              </span>
                            </div>
                            <div className="space-y-2.5">
                              {msg.citations.map((cite, cIdx) => {
                                const safeHref = /^https?:\/\//i.test(cite.url || '') ? cite.url : null;
                                const sourceLabel = cite.sourceName || (() => {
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
                                    className="rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-3 transition-colors hover:border-blue-500/40"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                          <span className="inline-flex items-center gap-1 rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700 dark:text-zinc-300">
                                            [{cIdx + 1}] {sourceLabel}
                                          </span>
                                          <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                            <Check className="h-3 w-3" /> Verified
                                          </span>
                                          {cite.isOfficialSa && (
                                            <span className="inline-flex items-center rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400 border border-blue-500/20">
                                              Official SA
                                            </span>
                                          )}
                                          {(cite.publishedAt || accessedDate) && (
                                            <span className="text-[11px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500">
                                              {cite.publishedAt || `Checked ${accessedDate}`}
                                            </span>
                                          )}
                                        </div>
                                        <h4 className="text-xs sm:text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
                                          {titleText}
                                        </h4>
                                      </div>
                                      {safeHref && (
                                        <a
                                          href={safeHref}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          title={`Open source: ${safeHref}`}
                                          className="inline-flex items-center gap-1 shrink-0 rounded-md border border-zinc-200 dark:border-zinc-700 px-2 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                                        >
                                          <span>Source</span>
                                          <ExternalLink className="h-3 w-3" />
                                        </a>
                                      )}
                                    </div>
                                    {cite.snippet && (
                                      <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                                        {cite.snippet}
                                      </p>
                                    )}
                                  </div>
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

                            {!msg.id.startsWith('aborted-') && !msg.id.startsWith('failed-') && !msg.id.startsWith('temp-') && (
                              <div className="relative" data-export-menu-root="true">
                                <button
                                  type="button"
                                  disabled={exportingMsgId === msg.id}
                                  aria-expanded={openExportMenuId === msg.id}
                                  aria-haspopup="menu"
                                  onClick={() =>
                                    setOpenExportMenuId((prev) => (prev === msg.id ? null : msg.id))
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                  <span>
                                    {exportingMsgId === msg.id
                                      ? 'Exporting...'
                                      : exportSuccessMsgId === msg.id
                                      ? 'Exported'
                                      : 'Export as'}
                                  </span>
                                  <ChevronDown className="h-3 w-3 opacity-70" />
                                </button>

                                {openExportMenuId === msg.id && (
                                  <div
                                    role="menu"
                                    aria-label="Export response format"
                                    className="absolute left-0 bottom-full mb-1 z-20 w-44 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-1 shadow-lg"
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
                                        className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                      >
                                        <span>{opt.label}</span>
                                        <span className="font-mono text-[10px] uppercase text-zinc-400">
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

      {/* Composer + Suggestion Carousel */}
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
        isEmpty={isEmpty}
        suggestions={activeSuggestions}
        onSelectSuggestion={(item) => void handleSend(item.prompt, item.preset)}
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
      open={modelSheetOpen}
      onClose={() => setModelSheetOpen(false)}
      presets={presets}
      selectedPreset={selectedPreset}
      selectedProfile={selectedPublicProfile}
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
