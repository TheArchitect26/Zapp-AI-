import {
  Activity,
  AlertTriangle,
  Bell,
  BookOpen,
  Brain,
  CheckCircle2,
  Code2,
  Cpu,
  FlaskConical,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  CerebralArchitectureMap,
  CerebralBridgeLogEntry,
  CerebralBridgeRequestType,
  CerebralDefectFinding,
  CerebralImprovementRecord,
  CerebralMemoryCategory,
  CerebralMemoryEntry,
  CerebralMessage,
  CerebralNotification,
  CerebralOverviewPayload,
  CerebralPredictionMetrics,
  CerebralPredictionRecord,
  CerebralProviderEvaluation,
} from '../../shared/cerebral';
import { ownerApi } from '../lib/ownerApi';
import { MarkdownRenderer } from './MarkdownRenderer';

type CerebralSubTab = 'chat' | 'architecture' | 'improvements' | 'predictions' | 'memory';

const QUICK_PROMPTS = [
  'How is our algorithm performing?',
  'Audit the entire Zapp AI architecture',
  'How accurate are our predictions?',
  'What can we learn from other AI models?',
];

const SEVERITY_STYLES: Record<string, string> = {
  critical: 'border-red-500/40 bg-red-500/15 text-red-300',
  high: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  medium: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
  low: 'border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] text-[var(--zapp-text-secondary)]',
  warning: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  info: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
};

const RISK_STYLES: Record<string, string> = {
  high: 'border-red-500/40 bg-red-500/15 text-red-300',
  medium: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  low: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
};

function fmtNum(val: number | null | undefined, digits = 3): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : '—';
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function CerebralIntelligenceTab() {
  const [subTab, setSubTab] = useState<CerebralSubTab>('chat');
  const [overview, setOverview] = useState<CerebralOverviewPayload | null>(null);
  const [messages, setMessages] = useState<CerebralMessage[]>([]);
  const [notifications, setNotifications] = useState<CerebralNotification[]>([]);
  const [architecture, setArchitecture] = useState<CerebralArchitectureMap | null>(null);
  const [defects, setDefects] = useState<CerebralDefectFinding[]>([]);
  const [codeFiles, setCodeFiles] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [fileContent, setFileContent] = useState<{
    filePath: string;
    sizeBytes: number;
    lineCount: number;
    sha256: string;
    truncated: boolean;
    content: string;
    redacted: boolean;
  } | null>(null);
  const [codeSearchQuery, setCodeSearchQuery] = useState('');
  const [codeMatches, setCodeMatches] = useState<Array<{ filePath: string; line: number; preview: string }>>([]);
  const [improvements, setImprovements] = useState<CerebralImprovementRecord[]>([]);
  const [predictions, setPredictions] = useState<CerebralPredictionRecord[]>([]);
  const [predMetrics, setPredMetrics] = useState<CerebralPredictionMetrics | null>(null);
  const [providers, setProviders] = useState<CerebralProviderEvaluation[]>([]);
  const [memoryEntries, setMemoryEntries] = useState<CerebralMemoryEntry[]>([]);
  const [bridgeLogs, setBridgeLogs] = useState<CerebralBridgeLogEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusNote, setStatusNote] = useState('');

  // Chat state
  const [chatInput, setChatInput] = useState('');

  // Prediction form state
  const [predDomain, setPredDomain] = useState('routing_accuracy');
  const [predSubject, setPredSubject] = useState('');
  const [predOutcome, setPredOutcome] = useState('');
  const [predProb, setPredProb] = useState('0.70');

  // Memory form state
  const [memQuery, setMemQuery] = useState('');
  const [memCategory, setMemCategory] = useState<CerebralMemoryCategory>('lesson');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');

  // Bridge trigger state
  const [bridgeType, setBridgeType] = useState<CerebralBridgeRequestType>('audit');
  const [bridgeSummary, setBridgeSummary] = useState('');

  const loadAll = useCallback(async () => {
    setErrorMsg('');
    try {
      const [ov, msgs, notifs, arch, filesRes, imps, preds, provs, mem, logs] = await Promise.all([
        ownerApi.getCerebralOverview(),
        ownerApi.getCerebralMessages(60),
        ownerApi.getCerebralNotifications(),
        ownerApi.getCerebralArchitecture(),
        ownerApi.listCerebralCodeFiles('server'),
        ownerApi.getCerebralImprovements(),
        ownerApi.getCerebralPredictions(),
        ownerApi.evaluateCerebralProviders(),
        ownerApi.getCerebralMemory(memQuery),
        ownerApi.getCerebralBridgeLogs(),
      ]);
      setOverview(ov);
      setMessages(msgs.messages);
      setNotifications(notifs.notifications);
      setArchitecture(arch.architecture);
      setDefects(arch.defects);
      setCodeFiles(filesRes.files);
      setImprovements(imps.improvements);
      setPredictions(preds.predictions);
      setPredMetrics(preds.metrics);
      setProviders(provs.evaluations);
      setMemoryEntries(mem.entries);
      setBridgeLogs(logs.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Cerebral AI telemetry.');
    } finally {
      setLoading(false);
    }
  }, [memQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleVerifyApi = async () => {
    setBusyAction('verify');
    setErrorMsg('');
    setStatusNote('');
    try {
      const res = await ownerApi.verifyCerebralStatus();
      setStatusNote(
        res.apiStatus.ok
          ? `Cerebral API verified (${res.apiStatus.endpointHost} · ${res.apiStatus.model}).`
          : res.apiStatus.lastError || 'Cerebral API is not configured or failed verification.'
      );
      const ov = await ownerApi.getCerebralOverview();
      setOverview(ov);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'API verification failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSendChat = async (text?: string) => {
    const content = (text ?? chatInput).trim();
    if (!content || busyAction === 'chat') return;
    setBusyAction('chat');
    setErrorMsg('');
    try {
      const res = await ownerApi.sendCerebralChat(content);
      setMessages((prev) => [...prev, res.ownerMessage, res.cerebralMessage]);
      if (!text) setChatInput('');
      void ownerApi.getCerebralOverview().then(setOverview).catch(() => {});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send message to Cerebral AI.');
    } finally {
      setBusyAction('');
    }
  };

  const handleMarkRead = async (id: string) => {
    try {
      await ownerApi.markCerebralNotificationRead(id);
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
      void ownerApi.getCerebralOverview().then(setOverview).catch(() => {});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to mark alert read.');
    }
  };

  const handleRunAudit = async () => {
    setBusyAction('audit');
    setErrorMsg('');
    setStatusNote('');
    try {
      const res = await ownerApi.runCerebralAudit();
      setArchitecture(res.architecture);
      setDefects(res.defects);
      setStatusNote(
        `Audit complete: ${res.architecture.totalAuthorizedFiles} files scanned, ${res.defects.length} finding(s), system=${res.health.status}.`
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Architecture audit failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleReadFile = async (relPath: string) => {
    setSelectedFile(relPath);
    setErrorMsg('');
    try {
      const res = await ownerApi.readCerebralCodeFile(relPath);
      setFileContent(res.file);
    } catch (err) {
      setFileContent(null);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to read source file.');
    }
  };

  const handleCodeSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (codeSearchQuery.trim().length < 2) return;
    setBusyAction('search');
    setErrorMsg('');
    try {
      const res = await ownerApi.searchCerebralCode(codeSearchQuery.trim());
      setCodeMatches(res.matches);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Code search failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleTestImprovement = async (id: string) => {
    setBusyAction(`test:${id}`);
    setErrorMsg('');
    setStatusNote('');
    try {
      const res = await ownerApi.testCerebralImprovement(id);
      setStatusNote(`Isolated test finished for "${res.improvement.title}": status=${res.improvement.status}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Isolated test failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDecideImprovement = async (id: string, decision: 'approved' | 'rejected') => {
    setBusyAction(`decide:${id}`);
    setErrorMsg('');
    setStatusNote('');
    try {
      const res = await ownerApi.decideCerebralImprovement(
        id,
        decision,
        decision === 'approved' ? 'Approved by owner in MCY Command Centre' : 'Rejected by owner in MCY Command Centre'
      );
      setStatusNote(`Owner decision recorded: ${res.improvement.status}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Decision failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRollbackImprovement = async (id: string) => {
    setBusyAction(`rollback:${id}`);
    setErrorMsg('');
    setStatusNote('');
    try {
      const res = await ownerApi.rollbackCerebralImprovement(id, 'Owner-initiated rollback from MCY Command Centre');
      setStatusNote(`Improvement rolled back (${res.improvement.versionTag}).`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRecordPrediction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!predSubject.trim() || !predOutcome.trim()) return;
    setBusyAction('pred');
    setErrorMsg('');
    try {
      await ownerApi.recordCerebralPrediction({
        domain: predDomain,
        subject: predSubject.trim(),
        predictedOutcome: predOutcome.trim(),
        predictedProbability: Number(predProb),
      });
      setPredSubject('');
      setPredOutcome('');
      setStatusNote('Prediction logged (probability strictly calibrated below 100%).');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log prediction.');
    } finally {
      setBusyAction('');
    }
  };

  const handleResolvePrediction = async (id: string, actualOutcome: 0 | 1) => {
    setBusyAction(`resolve:${id}`);
    setErrorMsg('');
    try {
      await ownerApi.resolveCerebralPrediction(id, {
        actualOutcome,
        outcomeNotes: `Resolved by owner as ${actualOutcome === 1 ? 'occurred' : 'did not occur'}`,
      });
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to resolve prediction.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRecordMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memTitle.trim() || !memContent.trim()) return;
    setBusyAction('memory');
    setErrorMsg('');
    try {
      await ownerApi.recordCerebralMemory({
        category: memCategory,
        title: memTitle.trim(),
        content: memContent.trim(),
        outcomeStatus: 'info',
      });
      setMemTitle('');
      setMemContent('');
      setStatusNote('Technical memory entry saved.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save memory entry.');
    } finally {
      setBusyAction('');
    }
  };

  const handleTriggerBridge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bridgeSummary.trim()) return;
    setBusyAction('bridge');
    setErrorMsg('');
    try {
      const res = await ownerApi.requestCerebralBridgeAnalysis({
        requestType: bridgeType,
        summary: bridgeSummary.trim(),
      });
      setBridgeSummary('');
      setStatusNote(`Advisory bridge (${res.requestType}): ${res.summary}`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bridge request failed.');
    } finally {
      setBusyAction('');
    }
  };

  if (loading && !overview) {
    return (
      <div className="flex flex-1 items-center justify-center p-10 text-xs text-[var(--zapp-text-secondary)] gap-2">
        <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
        Loading Cerebral AI Architect Command Centre...
      </div>
    );
  }

  const subTabs: Array<{ id: CerebralSubTab; label: string; icon: typeof MessageSquare }> = [
    { id: 'chat', label: 'Chat & Alerts', icon: MessageSquare },
    { id: 'architecture', label: 'Architecture & Code', icon: Code2 },
    { id: 'improvements', label: 'Improvements & Approvals', icon: FlaskConical },
    { id: 'predictions', label: 'Predictions & Providers', icon: TrendingUp },
    { id: 'memory', label: 'Evolution & Memory', icon: History },
  ];

  const apiStatus = overview?.apiStatus;

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
      {/* Header Banner */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 shrink-0">
            <Brain className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">Cerebral AI — Additional Intelligence Provider</h2>
              <span className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                Owner Only
              </span>
              <span className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-cyan-300">
                Legacy Tools Retained
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--zapp-text-secondary)]">
              Additional provider for {overview?.identity.creator || 'Musa'} ({overview?.identity.organization || 'MCY'}). Google Gemini and OpenRouter now lead MCY Algorithm engineering and audits jointly under the single Central Algorithm ({overview?.systemHealth.centralAlgorithmId || 'zapp-central-v1'}).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleVerifyApi}
            disabled={busyAction === 'verify'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--zapp-bg-hover)] disabled:opacity-50"
          >
            {busyAction === 'verify' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 text-cyan-400" />}
            Verify API
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--zapp-bg-hover)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Feedback banners */}
      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {statusNote && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusNote}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--zapp-text-secondary)]">API Connectivity</div>
          <div className={`mt-1 text-sm font-semibold ${apiStatus?.configured ? 'text-emerald-400' : 'text-amber-400'}`}>
            {apiStatus?.configured ? (apiStatus.lastVerifyOk === false ? 'Auth Error' : 'Configured') : 'Key Missing'}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)] truncate">{apiStatus?.model || '—'}</div>
        </div>

        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--zapp-text-secondary)]">System Health</div>
          <div className={`mt-1 text-sm font-semibold ${overview?.systemHealth.ok ? 'text-emerald-400' : 'text-red-400'}`}>
            {overview?.systemHealth.status.toUpperCase() || '—'}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)]">
            ZKN {overview?.systemHealth.zknSeeded ?? 0}/{overview?.systemHealth.zknRegistered ?? 0}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--zapp-text-secondary)]">Pending Approvals</div>
          <div className="mt-1 text-sm font-semibold text-amber-400">
            {overview?.improvementCounts.pendingApproval ?? 0}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)]">
            {overview?.improvementCounts.failedTests ?? 0} failed tests
          </div>
        </div>

        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--zapp-text-secondary)]">Prediction Brier</div>
          <div className="mt-1 text-sm font-semibold">
            {fmtNum(overview?.predictionMetrics.brierScore)}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)]">
            ECE {fmtNum(overview?.predictionMetrics.calibrationError)}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--zapp-text-secondary)]">Concept Drift</div>
          <div className={`mt-1 text-sm font-semibold ${overview?.predictionMetrics.driftDetected ? 'text-red-400' : 'text-emerald-400'}`}>
            {overview?.predictionMetrics.driftDetected ? 'Detected' : 'Stable'}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)]">
            {overview?.predictionMetrics.resolvedCount ?? 0} resolved
          </div>
        </div>

        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--zapp-text-secondary)]">Unread Alerts</div>
          <div className={`mt-1 text-sm font-semibold ${(overview?.unreadNotificationsCount ?? 0) > 0 ? 'text-amber-400' : ''}`}>
            {overview?.unreadNotificationsCount ?? 0}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--zapp-text-secondary)] truncate">
            Audit: {fmtTime(overview?.lastAuditAt)}
          </div>
        </div>
      </div>

      {/* Assignment strip */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3.5 py-2 text-xs">
        <Activity className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
        <span className="text-[var(--zapp-text-secondary)]">Active Assignment:</span>
        <span className="font-medium">{overview?.activeAssignment}</span>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-[var(--zapp-border)] pb-2">
        {subTabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              subTab === id
                ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                : 'border border-transparent text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-surface)] hover:text-[var(--zapp-text-primary)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* ==================== CHAT & ALERTS ==================== */}
      {subTab === 'chat' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 flex flex-col rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden min-h-[460px]">
            <div className="flex items-center justify-between border-b border-[var(--zapp-border)] px-4 py-2.5">
              <span className="text-xs font-semibold">Direct Conversation — Musa & Cerebral AI</span>
              <span className="text-[10px] text-[var(--zapp-text-secondary)]">
                {apiStatus?.configured ? 'Live API Mode' : 'Grounded Local Snapshot Mode (set CEREBRAL_API_KEY for live inference)'}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3 max-h-[420px]">
              {messages.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--zapp-text-secondary)] space-y-2">
                  <Brain className="mx-auto h-7 w-7 text-cyan-400/70" />
                  <p>Ask Cerebral AI about Zapp AI health, architecture, predictions, or model performance.</p>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                      m.role === 'owner'
                        ? 'ml-8 border-amber-500/30 bg-amber-500/10'
                        : 'mr-8 border-[var(--zapp-border)] bg-[var(--zapp-bg-app)]'
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--zapp-text-secondary)]">
                      <span className="font-semibold uppercase tracking-wide">
                        {m.role === 'owner' ? 'Musa (Owner)' : 'Cerebral AI'}
                      </span>
                      <span>
                        {m.isFallback ? 'grounded fallback · ' : m.isLiveApi ? 'live API · ' : ''}
                        {fmtTime(m.createdAt)}
                      </span>
                    </div>
                    {m.role === 'cerebral' ? (
                      <MarkdownRenderer content={m.content} />
                    ) : (
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="border-t border-[var(--zapp-border)] p-3 space-y-2 bg-[var(--zapp-bg-app)]/50">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp}
                    type="button"
                    disabled={busyAction === 'chat'}
                    onClick={() => void handleSendChat(qp)}
                    className="rounded-md border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2 py-1 text-[10px] text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)] hover:border-cyan-500/40"
                  >
                    {qp}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendChat();
                }}
                className="flex gap-2"
              >
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Talk directly to Cerebral AI..."
                  className="flex-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-2 text-xs outline-none focus:border-cyan-500/60"
                />
                <button
                  type="submit"
                  disabled={!chatInput.trim() || busyAction === 'chat'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {busyAction === 'chat' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  Send
                </button>
              </form>
            </div>
          </div>

          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Bell className="h-4 w-4 text-amber-400" />
                Proactive Alerts
              </div>
              <span className="text-[10px] text-[var(--zapp-text-secondary)]">
                {notifications.filter((n) => !n.isRead).length} unread
              </span>
            </div>
            <div className="space-y-2 max-h-[440px] overflow-y-auto">
              {notifications.length === 0 ? (
                <p className="text-xs text-[var(--zapp-text-secondary)]">No proactive alerts recorded yet.</p>
              ) : (
                notifications.map((n) => (
                  <div
                    key={n.id}
                    className={`rounded-xl border p-3 text-xs space-y-1 ${
                      n.isRead ? 'border-[var(--zapp-border)] opacity-70' : SEVERITY_STYLES[n.severity] || 'border-[var(--zapp-border)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold">{n.title}</span>
                      {!n.isRead && (
                        <button
                          type="button"
                          onClick={() => void handleMarkRead(n.id)}
                          className="shrink-0 rounded border border-current/30 px-1.5 py-0.5 text-[10px] hover:bg-white/10"
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] opacity-90">{n.detail}</p>
                    <div className="text-[10px] opacity-70">{n.category} · {fmtTime(n.createdAt)}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== ARCHITECTURE & CODE ==================== */}
      {subTab === 'architecture' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
            <div>
              <h3 className="text-sm font-semibold">Live Read-Only Code Intelligence</h3>
              <p className="text-xs text-[var(--zapp-text-secondary)]">
                {architecture?.totalAuthorizedFiles ?? 0} authorized source files indexed. Secrets, `.env*`, `data/`, and traversal paths are strictly blocked and redacted.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleRunAudit()}
              disabled={busyAction === 'audit'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              {busyAction === 'audit' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              Run Full Audit
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {(architecture?.subsystems || []).map((s) => (
              <div key={s.id} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{s.label}</span>
                  <span className={`text-[10px] font-semibold ${s.present ? 'text-emerald-400' : 'text-red-400'}`}>
                    {s.fileCount} files
                  </span>
                </div>
                <p className="text-[11px] text-[var(--zapp-text-secondary)]">{s.summary}</p>
                <div className="text-[10px] text-[var(--zapp-text-secondary)] truncate">{s.paths.join(', ')}</div>
              </div>
            ))}
          </div>

          {/* Static defects */}
          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5">
            <h3 className="text-xs font-semibold">Static Code Defect Findings ({defects.length})</h3>
            {defects.length === 0 ? (
              <p className="text-xs text-emerald-400">No static security or reliability defects flagged.</p>
            ) : (
              <div className="space-y-2 max-h-[260px] overflow-y-auto">
                {defects.map((d) => (
                  <div key={d.id} className={`rounded-xl border p-3 text-xs space-y-1 ${SEVERITY_STYLES[d.severity] || ''}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleReadFile(d.filePath)}
                        className="font-mono text-[11px] font-semibold underline-offset-2 hover:underline"
                      >
                        {d.filePath}:{d.line}
                      </button>
                      <span className="text-[10px] uppercase font-semibold">{d.severity} · {d.category}</span>
                    </div>
                    <div>{d.summary}</div>
                    <div className="text-[10px] opacity-80">{d.recommendation}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Read-only file browser + search */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <form onSubmit={handleCodeSearch} className="flex gap-1.5">
                <input
                  value={codeSearchQuery}
                  onChange={(e) => setCodeSearchQuery(e.target.value)}
                  placeholder="Search authorized code..."
                  className="flex-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1.5 text-xs outline-none focus:border-cyan-500/60"
                />
                <button
                  type="submit"
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1.5 text-xs hover:bg-[var(--zapp-bg-hover)]"
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
              </form>
              {codeMatches.length > 0 && (
                <div className="space-y-1 max-h-[150px] overflow-y-auto border-b border-[var(--zapp-border)] pb-2">
                  <div className="text-[10px] font-semibold uppercase text-cyan-400">Matches ({codeMatches.length})</div>
                  {codeMatches.map((m, idx) => (
                    <button
                      key={`${m.filePath}:${m.line}:${idx}`}
                      type="button"
                      onClick={() => void handleReadFile(m.filePath)}
                      className="block w-full truncate rounded px-1.5 py-1 text-left font-mono text-[10px] hover:bg-[var(--zapp-bg-hover)]"
                    >
                      {m.filePath}:{m.line} — {m.preview}
                    </button>
                  ))}
                </div>
              )}
              <div className="text-[10px] font-semibold uppercase text-[var(--zapp-text-secondary)]">Server Files ({codeFiles.length})</div>
              <div className="space-y-0.5 max-h-[300px] overflow-y-auto">
                {codeFiles.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => void handleReadFile(f)}
                    className={`block w-full truncate rounded px-2 py-1 text-left font-mono text-[11px] ${
                      selectedFile === f
                        ? 'bg-cyan-500/15 text-cyan-300'
                        : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-hover)] hover:text-[var(--zapp-text-primary)]'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="lg:col-span-2 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 flex flex-col min-h-[380px]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--zapp-border)] pb-2 mb-2 text-xs">
                <span className="font-mono font-semibold">{fileContent?.filePath || 'Select a file to inspect (read-only)'}</span>
                {fileContent && (
                  <span className="text-[10px] text-[var(--zapp-text-secondary)]">
                    {fileContent.lineCount} lines · {fileContent.redacted ? 'secrets redacted' : 'clean'}
                    {fileContent.truncated ? ' · truncated' : ''}
                  </span>
                )}
              </div>
              <pre className="flex-1 overflow-auto rounded-lg bg-[var(--zapp-bg-app)] p-3 font-mono text-[11px] leading-relaxed text-[var(--zapp-text-secondary)] max-h-[400px]">
                {fileContent ? fileContent.content : 'Choose any file on the left or click a defect reference to inspect live redacted source code.'}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ==================== IMPROVEMENTS & APPROVALS ==================== */}
      {subTab === 'improvements' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200 flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              <strong>Ironclad No-Self-Approval:</strong> Cerebral AI can diagnose, snapshot, propose patches, and run isolated tests, but AI/system actors are strictly blocked (`403`) from approving changes. Only an authenticated human MCY owner can approve or roll back improvements.
            </span>
          </div>

          {improvements.length === 0 ? (
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-8 text-center text-xs text-[var(--zapp-text-secondary)]">
              No improvement proposals queued yet. Run a full audit or submit a proposal via the Cerebral API.
            </div>
          ) : (
            <div className="space-y-3">
              {improvements.map((imp) => (
                <div key={imp.id} className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">{imp.title}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${RISK_STYLES[imp.riskTier] || ''}`}>
                          {imp.riskTier} risk
                        </span>
                        <span className="rounded border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-1.5 py-0.5 text-[10px] font-mono">
                          {imp.status}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--zapp-text-secondary)]">
                        {imp.versionTag} · {imp.category} · Targets: {imp.targetFiles.join(', ') || 'none'}
                      </div>
                    </div>
                    <span className="text-[10px] text-[var(--zapp-text-secondary)]">{fmtTime(imp.createdAt)}</span>
                  </div>

                  <p className="text-[var(--zapp-text-secondary)]"><strong>Root Cause:</strong> {imp.rootCause}</p>
                  {imp.rationale && <p className="text-[var(--zapp-text-secondary)]"><strong>Rationale:</strong> {imp.rationale}</p>}

                  {imp.priorFailureWarning && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300">
                      <strong>Memory Warning:</strong> {imp.priorFailureWarning}
                    </div>
                  )}

                  {imp.testResults && (
                    <div className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-2 text-[11px] space-y-1">
                      <div>
                        <strong>Isolated Test:</strong> {imp.testResults.testsPassed} passed, {imp.testResults.testsFailed} failed · Security scan:{' '}
                        <span className={imp.testResults.securityScanPassed ? 'text-emerald-400' : 'text-red-400'}>
                          {imp.testResults.securityScanPassed ? 'passed' : 'failed'}
                        </span>
                        {imp.testResults.regressionDetected && <span className="ml-2 text-red-400 font-semibold">REGRESSION DETECTED</span>}
                      </div>
                      {imp.testResults.output && (
                        <div className="font-mono text-[10px] text-[var(--zapp-text-secondary)]">{imp.testResults.output}</div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-[var(--zapp-border)]">
                    <button
                      type="button"
                      disabled={busyAction === `test:${imp.id}`}
                      onClick={() => void handleTestImprovement(imp.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-3 py-1.5 text-[11px] font-medium hover:bg-[var(--zapp-bg-hover)] disabled:opacity-50"
                    >
                      <FlaskConical className="h-3 w-3 text-cyan-400" />
                      Run Isolated Test
                    </button>

                    {['proposed', 'patched', 'tested', 'awaiting_approval', 'failed_tests'].includes(imp.status) && (
                      <>
                        <button
                          type="button"
                          disabled={busyAction === `decide:${imp.id}`}
                          onClick={() => void handleDecideImprovement(imp.id, 'approved')}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `decide:${imp.id}`}
                          onClick={() => void handleDecideImprovement(imp.id, 'rejected')}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {['approved', 'deployed'].includes(imp.status) && (
                      <button
                        type="button"
                        disabled={busyAction === `rollback:${imp.id}`}
                        onClick={() => void handleRollbackImprovement(imp.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Rollback
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================== PREDICTIONS & PROVIDERS ==================== */}
      {subTab === 'predictions' && (
        <div className="space-y-4">
          {/* Prediction Metrics */}
          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Predictive Intelligence Calibration</h3>
              <span className={`text-[11px] font-semibold ${predMetrics?.driftDetected ? 'text-red-400' : 'text-emerald-400'}`}>
                {predMetrics?.driftDetected ? `Drift Alert: ${predMetrics.driftDetail}` : 'No Concept Drift Detected'}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs">
              {[
                ['Brier Score', fmtNum(predMetrics?.brierScore)],
                ['Log Loss', fmtNum(predMetrics?.logLoss)],
                ['Precision', fmtNum(predMetrics?.precision)],
                ['Recall', fmtNum(predMetrics?.recall)],
                ['Calib Error (ECE)', fmtNum(predMetrics?.calibrationError)],
                ['MAE', fmtNum(predMetrics?.mae)],
                ['RMSE', fmtNum(predMetrics?.rmse)],
              ].map(([label, val]) => (
                <div key={label} className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-2.5">
                  <div className="text-[10px] text-[var(--zapp-text-secondary)]">{label}</div>
                  <div className="mt-0.5 text-sm font-semibold font-mono">{val}</div>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-[var(--zapp-text-secondary)]">
              {predMetrics?.disclaimer || 'Probabilities are strictly clamped inside [0.01, 0.99]. Cerebral never manufactures 100% certainty.'}
            </p>
          </div>

          {/* Record prediction form */}
          <form onSubmit={handleRecordPrediction} className="grid grid-cols-1 md:grid-cols-5 gap-2 rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
            <input
              value={predDomain}
              onChange={(e) => setPredDomain(e.target.value)}
              placeholder="Domain"
              className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-2 text-xs outline-none focus:border-cyan-500/60"
            />
            <input
              value={predSubject}
              onChange={(e) => setPredSubject(e.target.value)}
              placeholder="Subject / hypothesis"
              className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-2 text-xs outline-none focus:border-cyan-500/60"
            />
            <input
              value={predOutcome}
              onChange={(e) => setPredOutcome(e.target.value)}
              placeholder="Predicted outcome"
              className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-2 text-xs outline-none focus:border-cyan-500/60"
            />
            <input
              type="number"
              step="0.01"
              min="0.01"
              max="0.99"
              value={predProb}
              onChange={(e) => setPredProb(e.target.value)}
              className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-2 text-xs outline-none focus:border-cyan-500/60"
            />
            <button
              type="submit"
              disabled={busyAction === 'pred'}
              className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              Log Prediction
            </button>
          </form>

          {/* Prediction table */}
          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--zapp-border)] text-[10px] uppercase text-[var(--zapp-text-secondary)]">
                <tr>
                  <th className="px-3 py-2">Domain</th>
                  <th className="px-3 py-2">Subject</th>
                  <th className="px-3 py-2">Prob.</th>
                  <th className="px-3 py-2">Outcome</th>
                  <th className="px-3 py-2">Brier</th>
                  <th className="px-3 py-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--zapp-border)]">
                {predictions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-[var(--zapp-text-secondary)]">
                      No predictions logged yet.
                    </td>
                  </tr>
                ) : (
                  predictions.map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2 font-mono text-[11px]">{p.domain}</td>
                      <td className="px-3 py-2">{p.subject}</td>
                      <td className="px-3 py-2 font-mono">{(p.predictedProbability * 100).toFixed(1)}%</td>
                      <td className="px-3 py-2">{p.actualOutcome === null ? 'Pending' : p.actualOutcome === 1 ? 'Occurred' : 'Missed'}</td>
                      <td className="px-3 py-2 font-mono">{fmtNum(p.brierError)}</td>
                      <td className="px-3 py-2">
                        {p.actualOutcome === null ? (
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => void handleResolvePrediction(p.id, 1)}
                              className="rounded bg-emerald-600/80 px-2 py-0.5 text-[10px] text-white hover:bg-emerald-500"
                            >
                              Hit
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleResolvePrediction(p.id, 0)}
                              className="rounded bg-red-600/80 px-2 py-0.5 text-[10px] text-white hover:bg-red-500"
                            >
                              Miss
                            </button>
                          </div>
                        ) : (
                          <span className="text-[10px] text-[var(--zapp-text-secondary)]">Resolved</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Multi-API provider evaluation */}
          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3 overflow-x-auto">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4 text-cyan-400" />
              Multi-API Provider Ecosystem Evaluation (Read-Only Telemetry)
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--zapp-border)] text-[10px] uppercase text-[var(--zapp-text-secondary)]">
                <tr>
                  <th className="px-2 py-2">Provider</th>
                  <th className="px-2 py-2">State</th>
                  <th className="px-2 py-2">Requests</th>
                  <th className="px-2 py-2">Error Rate</th>
                  <th className="px-2 py-2">Avg Latency</th>
                  <th className="px-2 py-2">Est. Cost</th>
                  <th className="px-2 py-2">Posterior</th>
                  <th className="px-2 py-2">Recommendation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--zapp-border)]">
                {providers.map((p) => (
                  <tr key={p.providerId}>
                    <td className="px-2 py-2 font-medium">{p.displayName}</td>
                    <td className="px-2 py-2">
                      <span className={p.configured ? (p.healthy ? 'text-emerald-400' : 'text-red-400') : 'text-[var(--zapp-text-secondary)]'}>
                        {p.configured ? (p.healthy ? 'Healthy' : 'Degraded') : 'Unconfigured'}
                      </span>
                    </td>
                    <td className="px-2 py-2 font-mono">{p.requestCount}</td>
                    <td className="px-2 py-2 font-mono">{(p.errorRate * 100).toFixed(1)}%</td>
                    <td className="px-2 py-2 font-mono">{p.avgLatencyMs !== null ? `${Math.round(p.avgLatencyMs)}ms` : '—'}</td>
                    <td className="px-2 py-2 font-mono">${p.totalEstimatedCostUsd.toFixed(4)}</td>
                    <td className="px-2 py-2 font-mono">{fmtNum(p.calibratedPosterior)}</td>
                    <td className="px-2 py-2 text-[11px] text-[var(--zapp-text-secondary)]">{p.recommendation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== EVOLUTION & MEMORY ==================== */}
      {subTab === 'memory' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <BookOpen className="h-4 w-4 text-cyan-400" />
                Persistent Technical Memory
              </div>
              <input
                value={memQuery}
                onChange={(e) => setMemQuery(e.target.value)}
                placeholder="Search memory..."
                className="w-40 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] px-2.5 py-1 text-xs outline-none focus:border-cyan-500/60"
              />
            </div>

            <form onSubmit={handleRecordMemory} className="space-y-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3">
              <div className="flex gap-2">
                <select
                  value={memCategory}
                  onChange={(e) => setMemCategory(e.target.value as CerebralMemoryCategory)}
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2 py-1.5 text-xs"
                >
                  <option value="lesson">lesson</option>
                  <option value="architecture_decision">architecture_decision</option>
                  <option value="optimization">optimization</option>
                  <option value="bug">bug</option>
                  <option value="open_problem">open_problem</option>
                  <option value="benchmark">benchmark</option>
                </select>
                <input
                  value={memTitle}
                  onChange={(e) => setMemTitle(e.target.value)}
                  placeholder="Entry title"
                  className="flex-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2.5 py-1.5 text-xs outline-none"
                />
              </div>
              <textarea
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
                rows={2}
                placeholder="Record technical findings, constraints, or lessons..."
                className="w-full rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2.5 py-1.5 text-xs outline-none"
              />
              <button
                type="submit"
                disabled={busyAction === 'memory'}
                className="rounded-lg bg-cyan-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                Save Memory Entry
              </button>
            </form>

            <div className="space-y-2 max-h-[380px] overflow-y-auto">
              {memoryEntries.length === 0 ? (
                <p className="text-xs text-[var(--zapp-text-secondary)]">No technical memory entries found.</p>
              ) : (
                memoryEntries.map((m) => (
                  <div key={m.id} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">{m.title}</span>
                      <span className="rounded border border-[var(--zapp-border)] px-1.5 py-0.5 text-[10px] font-mono">
                        {m.category} · {m.outcomeStatus}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{m.content}</p>
                    <div className="text-[10px] text-[var(--zapp-text-secondary)]">{fmtTime(m.createdAt)}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <GitBranch className="h-4 w-4 text-amber-400" />
              Central Zapp Algorithm ↔ Cerebral Advisory Bridge
            </div>
            <p className="text-[11px] text-[var(--zapp-text-secondary)]">
              Advisory-only communication channel. Cerebral provides audits, diagnoses, and evaluations without silently overriding {overview?.systemHealth.centralAlgorithmId || 'zapp-central-v1'}.
            </p>

            <form onSubmit={handleTriggerBridge} className="space-y-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3">
              <div className="flex gap-2">
                <select
                  value={bridgeType}
                  onChange={(e) => setBridgeType(e.target.value as CerebralBridgeRequestType)}
                  className="rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2 py-1.5 text-xs"
                >
                  <option value="audit">audit</option>
                  <option value="diagnosis">diagnosis</option>
                  <option value="optimization">optimization</option>
                  <option value="prediction_eval">prediction_eval</option>
                  <option value="code_review">code_review</option>
                  <option value="security_assessment">security_assessment</option>
                  <option value="performance_analysis">performance_analysis</option>
                  <option value="failure_report">failure_report</option>
                </select>
                <input
                  value={bridgeSummary}
                  onChange={(e) => setBridgeSummary(e.target.value)}
                  placeholder="Request summary from Central Algorithm..."
                  className="flex-1 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-2.5 py-1.5 text-xs outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busyAction === 'bridge'}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                Send Advisory Request
              </button>
            </form>

            <div className="space-y-2 max-h-[380px] overflow-y-auto">
              {bridgeLogs.length === 0 ? (
                <p className="text-xs text-[var(--zapp-text-secondary)]">No bridge requests logged yet.</p>
              ) : (
                bridgeLogs.map((l) => (
                  <div key={l.id} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-app)] p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] font-semibold text-cyan-300">{l.requestType}</span>
                      <span className="text-[10px] text-[var(--zapp-text-secondary)]">{fmtTime(l.createdAt)}</span>
                    </div>
                    <div className="font-medium">{l.summary}</div>
                    <div className="text-[11px] text-[var(--zapp-text-secondary)]">{l.resultSummary}</div>
                    {l.recommendations.length > 0 && (
                      <ul className="list-disc pl-4 text-[10px] text-amber-200/90 space-y-0.5">
                        {l.recommendations.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
