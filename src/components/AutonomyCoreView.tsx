import {
  Activity,
  Brain,
  CheckCircle2,
  Cpu,
  GitBranch,
  HeartPulse,
  Menu,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { autonomyApi, type AutonomyOverview } from '../lib/autonomyApi';
import type { SafeUser } from '../types';

type TabId =
  | 'overview'
  | 'incidents'
  | 'devloop'
  | 'risk'
  | 'quant'
  | 'security'
  | 'memory'
  | 'improvements'
  | 'qc';

interface AutonomyCoreViewProps {
  user: SafeUser;
  onOpenMobileMenu: () => void;
}

const SAMPLE_BARS_HINT = `[
  {"timestamp":"2026-01-01","open":100,"high":102,"low":99,"close":101,"volume":12000},
  {"timestamp":"2026-01-02","open":101,"high":104,"low":100,"close":103,"volume":15000}
]`;

function fmtMoney(v: number | undefined): string {
  return `$${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function AutonomyCoreView({ user, onOpenMobileMenu }: AutonomyCoreViewProps) {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<TabId>('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [overview, setOverview] = useState<AutonomyOverview | null>(null);
  const [riskOrders, setRiskOrders] = useState<Array<Record<string, unknown>>>([]);
  const [riskPositions, setRiskPositions] = useState<Array<Record<string, unknown>>>([]);
  const [killReason, setKillReason] = useState('');
  const [orderForm, setOrderForm] = useState({
    symbol: 'AAPL',
    assetClass: 'stock',
    side: 'buy',
    quantity: '10',
    marketPrice: '200',
    avgDailyVolumeUsd: '50000000',
    estimatedSlippageBps: '5',
  });
  const [orderResult, setOrderResult] = useState<Record<string, unknown> | null>(null);

  const [barsText, setBarsText] = useState('');
  const [quantSymbol, setQuantSymbol] = useState('CUSTOM');
  const [quantAssetClass, setQuantAssetClass] = useState('stock');
  const [quantStrategy, setQuantStrategy] = useState<'sma_crossover' | 'rsi_mean_reversion'>('sma_crossover');
  const [quantOutput, setQuantOutput] = useState<Record<string, unknown> | null>(null);
  const [backtests, setBacktests] = useState<Array<Record<string, unknown>>>([]);

  const [scanScope, setScanScope] = useState('server/services');
  const [scanType, setScanType] = useState<'sast' | 'dependencies' | 'full_defensive'>('sast');
  const [secReports, setSecReports] = useState<Array<Record<string, unknown>>>([]);
  const [activeReport, setActiveReport] = useState<Record<string, unknown> | null>(null);

  const [memoryItems, setMemoryItems] = useState<Array<Record<string, unknown>>>([]);
  const [memQuery, setMemQuery] = useState('');
  const [memForm, setMemForm] = useState({ category: 'architecture', title: '', content: '', tags: '' });

  const [proposals, setProposals] = useState<Array<Record<string, unknown>>>([]);
  const [failureAnalysis, setFailureAnalysis] = useState<Record<string, unknown> | null>(null);
  const [propForm, setPropForm] = useState({ title: '', category: 'reliability', rootCause: '', branchName: '' });

  const [qcEvals, setQcEvals] = useState<Array<Record<string, unknown>>>([]);
  const [incidents, setIncidents] = useState<Array<Record<string, unknown>>>([]);
  const [telemetry, setTelemetry] = useState<Array<Record<string, unknown>>>([]);
  const [healingActions, setHealingActions] = useState<Array<Record<string, unknown>>>([]);
  const [evalReport, setEvalReport] = useState<Record<string, unknown> | null>(null);
  const [rollbackPolicy, setRollbackPolicy] = useState<Record<string, unknown> | null>(null);
  const [devCaps, setDevCaps] = useState<Record<string, unknown> | null>(null);
  const [devRuns, setDevRuns] = useState<Array<Record<string, unknown>>>([]);
  const [selectedRun, setSelectedRun] = useState<Record<string, unknown> | null>(null);
  const [devForm, setDevForm] = useState({
    title: '',
    implementationPlan: '',
    patchesJson: JSON.stringify(
      [
        {
          filePath: 'shared/example_helper.ts',
          action: 'create',
          content: 'export function safeAdd(a: number, b: number): number {\n  return a + b;\n}\n',
        },
        {
          filePath: 'tests/example_helper.test.ts',
          action: 'create',
          content:
            "import assert from 'node:assert/strict';\nimport { it } from 'node:test';\nimport { safeAdd } from '../shared/example_helper.ts';\n\nit('adds numbers safely', () => {\n  assert.equal(safeAdd(2, 3), 5);\n});\n",
        },
      ],
      null,
      2
    ),
  });
  const [qcForm, setQcForm] = useState({
    targetType: 'module',
    targetId: '',
    correctness: '85',
    security: '90',
    performance: '80',
    reliability: '85',
    maintainability: '85',
    resourceConsumption: '85',
    requirementsCompliance: '90',
    testsExecuted: '0',
    testsPassed: '0',
    testsFailed: '0',
  });

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const ov = await autonomyApi.getOverview();
      setOverview(ov);
      if (tab === 'incidents') {
        const [inc, tel, heal, pol] = await Promise.all([
          autonomyApi.getIncidents('all'),
          autonomyApi.getTelemetry(),
          autonomyApi.getHealingActions(),
          autonomyApi.getRollbackPolicy(),
        ]);
        setIncidents(inc.incidents);
        setTelemetry(tel.samples);
        setHealingActions(heal.actions);
        setRollbackPolicy(pol.policy);
      } else if (tab === 'devloop') {
        const [caps, runs] = await Promise.all([autonomyApi.getDevCapabilities(), autonomyApi.getDevRuns()]);
        setDevCaps(caps.capabilities);
        setDevRuns(runs.runs);
      } else if (tab === 'risk') {
        const [st, ord] = await Promise.all([autonomyApi.getRiskState(), autonomyApi.getRiskOrders()]);
        setRiskPositions(st.positions as unknown as Array<Record<string, unknown>>);
        setRiskOrders(ord.orders);
      } else if (tab === 'quant') {
        const bt = await autonomyApi.getBacktests();
        setBacktests(bt.backtests);
      } else if (tab === 'security') {
        const rp = await autonomyApi.getSecurityReports();
        setSecReports(rp.reports);
      } else if (tab === 'memory') {
        const mm = await autonomyApi.getMemory();
        setMemoryItems(mm.items);
      } else if (tab === 'improvements') {
        const ip = await autonomyApi.getImprovements();
        setProposals(ip.proposals);
      } else if (tab === 'qc') {
        const qc = await autonomyApi.getQcEvaluations();
        setQcEvals(qc.evaluations);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Core Engine data.');
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setError('');
    setTimeout(() => setNotice(''), 4000);
  };

  const handleKillSwitch = async (active: boolean) => {
    try {
      await autonomyApi.setKillSwitch(active, killReason || (active ? 'Manual admin halt' : 'Admin reset'));
      showNotice(active ? 'Persistent kill switch activated.' : 'Kill switch cleared.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kill switch update failed.');
    }
  };

  const handleSubmitPaperOrder = async () => {
    setError('');
    setOrderResult(null);
    try {
      const res = await autonomyApi.submitPaperOrder({
        idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        symbol: orderForm.symbol,
        assetClass: orderForm.assetClass,
        side: orderForm.side,
        orderType: 'market',
        quantity: Number(orderForm.quantity),
        marketPrice: Number(orderForm.marketPrice),
        marketDataTimestamp: new Date().toISOString(),
        avgDailyVolumeUsd: Number(orderForm.avgDailyVolumeUsd),
        estimatedSlippageBps: Number(orderForm.estimatedSlippageBps),
      });
      setOrderResult(res.result);
      showNotice('Paper order evaluated and filled.');
      await refresh();
    } catch (err) {
      const e = err as Error & { payload?: Record<string, unknown> };
      if (e.payload?.result) {
        setOrderResult(e.payload.result as Record<string, unknown>);
      }
      setError(e.message);
      await refresh();
    }
  };

  const parseBars = (): Array<Record<string, unknown>> => {
    if (!barsText.trim()) {
      throw new Error('Paste verified OHLCV JSON bars first. No synthetic market prices are generated.');
    }
    const parsed = JSON.parse(barsText);
    if (!Array.isArray(parsed)) throw new Error('OHLCV input must be a JSON array of bars.');
    return parsed as Array<Record<string, unknown>>;
  };

  const handleQuantAnalyze = async () => {
    try {
      const res = await autonomyApi.analyzeQuant({
        symbol: quantSymbol,
        assetClass: quantAssetClass,
        dataSourceStatus: 'user_supplied',
        bars: parseBars(),
      });
      setQuantOutput(res.analysis);
      showNotice('Analysis completed on user-supplied bars.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed.');
    }
  };

  const handleQuantBacktest = async () => {
    try {
      const res = await autonomyApi.runBacktest({
        name: `${quantSymbol} ${quantStrategy}`,
        symbol: quantSymbol,
        assetClass: quantAssetClass,
        strategyName: quantStrategy,
        dataSourceStatus: 'user_supplied',
        bars: parseBars(),
      });
      setQuantOutput(res.backtest);
      showNotice('Backtest and walk-forward validation saved.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed.');
    }
  };

  const handleRunScan = async () => {
    setLoading(true);
    try {
      const res = await autonomyApi.runSecurityScan(scanType, scanScope);
      setActiveReport(res.report);
      showNotice('Defensive security scan completed.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Security scan failed.');
    } finally {
      setLoading(false);
    }
  };

  const tabs: Array<{ id: TabId; label: string; icon: typeof Cpu }> = [
    { id: 'overview', label: 'Overview', icon: Cpu },
    { id: 'incidents', label: 'Incidents & Healing', icon: HeartPulse },
    { id: 'devloop', label: 'Self-Coding Lab', icon: GitBranch },
    { id: 'risk', label: 'Risk Engine', icon: ShieldAlert },
    { id: 'quant', label: 'Quant Lab', icon: TrendingUp },
    { id: 'security', label: 'Cybersecurity', icon: ShieldCheck },
    { id: 'memory', label: 'Tech Memory', icon: Brain },
    { id: 'improvements', label: 'Self-Improve', icon: Wrench },
    { id: 'qc', label: 'Quality Control', icon: CheckCircle2 },
  ];

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-[var(--zapp-bg-base)] text-[var(--zapp-text-primary)] overflow-hidden">
      {/* Header */}
      <header className="shrink-0 flex items-center justify-between gap-3 border-b border-[var(--zapp-border)] px-4 sm:px-6 py-3 bg-[var(--zapp-bg-surface)]">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open menu"
            className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl hover:bg-[var(--zapp-bg-elevated)]"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div>
            <h1 className="text-[17px] font-semibold leading-tight">Core Engine</h1>
            <p className="text-[12px] text-[var(--zapp-text-secondary)]">
              Autonomous orchestration, paper risk engine, quantitative research, defensive security & QC
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] px-3 py-2 text-[13px] hover:bg-[var(--zapp-bg-elevated)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </header>

      {/* Tabs */}
      <div className="shrink-0 flex items-center gap-1 overflow-x-auto border-b border-[var(--zapp-border)] px-4 sm:px-6 py-2 bg-[var(--zapp-bg-surface)]">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setError('');
              }}
              className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-[#1F6FFF] text-white'
                  : 'text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)] hover:text-[var(--zapp-text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 max-w-6xl w-full mx-auto">
        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-[13px] text-red-400">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-[13px] text-emerald-400">
            {notice}
          </div>
        )}

        {tab === 'overview' && overview && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
                <p className="text-[12px] text-[var(--zapp-text-secondary)]">Python Risk Engine</p>
                <p className="mt-1 text-[18px] font-semibold">
                  {overview.pythonRiskEngine.ok ? `Active (${overview.pythonRiskEngine.python})` : 'Unavailable'}
                </p>
                <p className="mt-1 text-[12px] text-[var(--zapp-text-muted)]">Mode: Paper trading only</p>
              </div>
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
                <p className="text-[12px] text-[var(--zapp-text-secondary)]">Global Kill Switch</p>
                <p className={`mt-1 text-[18px] font-semibold ${overview.riskState.killSwitchActive ? 'text-red-400' : 'text-emerald-400'}`}>
                  {overview.riskState.killSwitchActive ? 'HALTED' : 'Armed / Clear'}
                </p>
                <p className="mt-1 text-[12px] text-[var(--zapp-text-muted)]">Policy v{overview.riskState.version}</p>
              </div>
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
                <p className="text-[12px] text-[var(--zapp-text-secondary)]">Paper Equity</p>
                <p className="mt-1 text-[18px] font-semibold">{fmtMoney(overview.account.accountEquityUsd)}</p>
                <p className="mt-1 text-[12px] text-[var(--zapp-text-muted)]">{overview.openPositions} open position(s)</p>
              </div>
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
                <p className="text-[12px] text-[var(--zapp-text-secondary)]">System Specialists</p>
                <p className="mt-1 text-[18px] font-semibold">{overview.counts.systemAgents} agents</p>
                <p className="mt-1 text-[12px] text-[var(--zapp-text-muted)]">
                  {overview.counts.technicalMemory} memory entries · {overview.counts.qcEvaluations} QC checks
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <h2 className="text-[14px] font-semibold mb-3 flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#1F6FFF]" />
                Seeded Autonomous Specialists
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {overview.agents.map((ag) => (
                  <div key={ag.id} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-3">
                    <p className="text-[13px] font-semibold">{ag.name}</p>
                    <p className="text-[12px] text-[var(--zapp-text-secondary)]">{ag.role}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'incidents' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await autonomyApi.runSelfHealing();
                    showNotice(`Self-healing cycle done: ${res.actions.length} checks, ${res.recoveredJobs} job(s) recovered.`);
                    await refresh();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Healing cycle failed.');
                  }
                }}
                className="rounded-xl bg-[#1F6FFF] px-4 py-2 text-[13px] font-medium text-white"
              >
                Run Self-Healing Cycle
              </button>
              <button
                type="button"
                onClick={async () => {
                  await autonomyApi.sampleTelemetry();
                  showNotice('Runtime telemetry snapshot captured.');
                  await refresh();
                }}
                className="rounded-xl border border-[var(--zapp-border)] px-3 py-2 text-[13px] hover:bg-[var(--zapp-bg-elevated)]"
              >
                Sample Telemetry
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await autonomyApi.evaluateContinuous();
                  setEvalReport(res.report);
                  showNotice('Continuous improvement evaluation completed.');
                }}
                className="rounded-xl border border-[var(--zapp-border)] px-3 py-2 text-[13px] hover:bg-[var(--zapp-bg-elevated)]"
              >
                Evaluate System Health
              </button>
            </div>

            {telemetry[0] && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-[13px]">
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[11px] text-[var(--zapp-text-secondary)]">Heap / RSS Memory</p>
                  <p className="font-semibold">{String(telemetry[0].memoryHeapUsedMb)} MB / {String(telemetry[0].memoryRssMb)} MB</p>
                </div>
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[11px] text-[var(--zapp-text-secondary)]">CPU Load (1m)</p>
                  <p className="font-semibold">{String(telemetry[0].cpuLoad1m)} ({String(telemetry[0].cpuCount)} cores)</p>
                </div>
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[11px] text-[var(--zapp-text-secondary)]">Event Loop Lag</p>
                  <p className="font-semibold">{String(telemetry[0].eventLoopLagMs)} ms</p>
                </div>
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[11px] text-[var(--zapp-text-secondary)]">SQLite Health</p>
                  <p className={`font-semibold ${telemetry[0].dbHealthy ? 'text-emerald-400' : 'text-red-400'}`}>
                    {telemetry[0].dbHealthy ? 'Healthy' : 'Degraded'}
                  </p>
                </div>
              </div>
            )}

            {rollbackPolicy && isAdmin && (
              <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <span>Auto-Rollback Policy: <strong>{rollbackPolicy.autoRollbackEnabled ? 'Enabled' : 'Disabled (manual approval)'}</strong></span>
                <button
                  type="button"
                  onClick={async () => {
                    await autonomyApi.updateRollbackPolicy({ autoRollbackEnabled: !rollbackPolicy.autoRollbackEnabled });
                    showNotice('Rollback policy updated.');
                    await refresh();
                  }}
                  className="rounded-lg border border-[var(--zapp-border)] px-3 py-1 text-[12px] hover:bg-[var(--zapp-bg-elevated)]"
                >
                  Toggle Policy
                </button>
              </div>
            )}

            {evalReport && (
              <pre className="overflow-x-auto rounded-xl bg-[var(--zapp-bg-elevated)] p-3 text-[12px]">
                {JSON.stringify(evalReport, null, 2)}
              </pre>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2">
                <h3 className="text-[14px] font-semibold">Structured Incidents ({incidents.length})</h3>
                {incidents.length === 0 ? (
                  <p className="text-[12px] text-[var(--zapp-text-muted)]">No incidents recorded.</p>
                ) : (
                  <div className="space-y-2 max-h-80 overflow-y-auto text-[12px]">
                    {incidents.map((inc) => (
                      <div key={String(inc.id)} className="rounded-lg border border-[var(--zapp-border)] p-2.5 space-y-1">
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold">{String(inc.component)} ({String(inc.occurrences)}×)</span>
                          <span className="uppercase text-amber-400">{String(inc.severity)} · {String(inc.resolutionStatus)}</span>
                        </div>
                        <p className="text-[var(--zapp-text-secondary)]">{String(inc.errorMessage)}</p>
                        <p className="text-[11px] text-[var(--zapp-text-muted)]">Root cause: {String(inc.rootCause)}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2">
                <h3 className="text-[14px] font-semibold">Self-Healing Action Log ({healingActions.length})</h3>
                <div className="space-y-1.5 max-h-80 overflow-y-auto text-[12px]">
                  {healingActions.map((a) => (
                    <div key={String(a.id)} className="flex justify-between border-b border-[var(--zapp-border)] pb-1.5">
                      <span>{String(a.actionType)} → {String(a.target)}</span>
                      <span className={a.status === 'succeeded' ? 'text-emerald-400' : 'text-amber-400'}>{String(a.status)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'devloop' && (
          <div className="space-y-4">
            {devCaps && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12px]">
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[var(--zapp-text-secondary)]">Git Binary</p>
                  <p className="font-semibold">{devCaps.gitAvailable ? String(devCaps.gitVersion) : 'Missing'}</p>
                </div>
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[var(--zapp-text-secondary)]">Test & Typecheck</p>
                  <p className="font-semibold">{devCaps.tscAvailable && devCaps.tsxAvailable ? 'tsc + tsx Ready' : 'Partial'}</p>
                </div>
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[var(--zapp-text-secondary)]">GitHub PR API</p>
                  <p className="font-semibold">{devCaps.githubTokenConfigured ? 'Token Ready' : 'Local branch only'}</p>
                </div>
                <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3">
                  <p className="text-[var(--zapp-text-secondary)]">Live Auto-Deploy</p>
                  <p className="font-semibold text-emerald-400">Blocked (approval required)</p>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">Launch Isolated Git-Sandbox Self-Coding Run</h2>
              <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                Creates a real isolated git repository copy, commits patches on a new branch, runs real TypeScript and automated tests, executes security checks, and requests independent QA + admin approval before promotion.
              </p>
              {isAdmin ? (
                <>
                  <input value={devForm.title} onChange={(e) => setDevForm({ ...devForm, title: e.target.value })} placeholder="Change title (e.g. Add safe math helper with unit test)" className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                  <input value={devForm.implementationPlan} onChange={(e) => setDevForm({ ...devForm, implementationPlan: e.target.value })} placeholder="Implementation plan / root cause" className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                  <textarea rows={7} value={devForm.patchesJson} onChange={(e) => setDevForm({ ...devForm, patchesJson: e.target.value })} className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-3 font-mono text-[12px]" />
                  <button
                    type="button"
                    disabled={loading}
                    onClick={async () => {
                      setLoading(true);
                      try {
                        const patches = JSON.parse(devForm.patchesJson);
                        const res = await autonomyApi.startDevRun({
                          title: devForm.title || 'Isolated verified patch',
                          implementationPlan: devForm.implementationPlan || 'Apply and verify inside sandbox',
                          patches,
                        });
                        setSelectedRun(res.run);
                        showNotice(`Sandbox run completed with status: ${String(res.run.status)}`);
                        await refresh();
                      } catch (err) {
                        const e = err as Error & { payload?: Record<string, unknown> };
                        if (e.payload?.run) setSelectedRun(e.payload.run as Record<string, unknown>);
                        setError(e.message);
                        await refresh();
                      } finally {
                        setLoading(false);
                      }
                    }}
                    className="rounded-xl bg-[#1F6FFF] px-4 py-2 text-[13px] font-medium text-white disabled:opacity-50"
                  >
                    {loading ? 'Running Sandbox + QA...' : 'Run Isolated Branch + Tests + QA'}
                  </button>
                </>
              ) : (
                <p className="text-[12px] text-[var(--zapp-text-muted)]">Admin role required to trigger isolated self-coding runs.</p>
              )}
            </div>

            {selectedRun && (
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[14px] font-semibold">
                    {String(selectedRun.title)} — <span className="uppercase">{String(selectedRun.status)}</span>
                  </h3>
                  {isAdmin && (
                    <div className="flex gap-2">
                      {(['approve', 'reject', 'rollback'] as const).map((dec) => (
                        <button
                          key={dec}
                          type="button"
                          onClick={async () => {
                            try {
                              const res = await autonomyApi.decideDevRun(String(selectedRun.id), dec);
                              setSelectedRun(res.run);
                              showNotice(`Run marked ${dec}.`);
                              await refresh();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Decision failed.');
                            }
                          }}
                          className="rounded-lg border border-[var(--zapp-border)] px-3 py-1 text-[12px] capitalize hover:bg-[var(--zapp-bg-elevated)]"
                        >
                          {dec}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <pre className="overflow-x-auto max-h-96 rounded-xl bg-[var(--zapp-bg-elevated)] p-3 text-[11px]">
                  {JSON.stringify(selectedRun, null, 2)}
                </pre>
              </div>
            )}

            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <h3 className="text-[14px] font-semibold mb-2">Isolated Dev-Loop History ({devRuns.length})</h3>
              <div className="space-y-1.5 text-[12px]">
                {devRuns.map((r) => (
                  <button
                    key={String(r.id)}
                    type="button"
                    onClick={() => setSelectedRun(r)}
                    className="w-full flex justify-between border-b border-[var(--zapp-border)] pb-1.5 text-left hover:text-[#1F6FFF]"
                  >
                    <span>{String(r.title)} · <code>{String(r.gitBranch)}</code></span>
                    <span className="uppercase">{String(r.status)}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'risk' && overview && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-semibold">Independent Persistent Kill Switch</h2>
                  <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                    Hard limits execute in Python 3.11 outside AI control. AI agents cannot bypass or disable this gate.
                  </p>
                </div>
                <span className={`text-[13px] font-semibold ${overview.riskState.killSwitchActive ? 'text-red-400' : 'text-emerald-400'}`}>
                  {overview.riskState.killSwitchActive ? 'HALTED' : 'OPEN (Paper Mode)'}
                </span>
              </div>
              {isAdmin ? (
                <div className="flex flex-wrap gap-2">
                  <input
                    value={killReason}
                    onChange={(e) => setKillReason(e.target.value)}
                    placeholder="Reason for kill switch change..."
                    className="flex-1 min-w-[200px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleKillSwitch(true)}
                    className="rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2 text-[13px] font-medium text-white"
                  >
                    Activate Kill Switch
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleKillSwitch(false)}
                    className="rounded-xl border border-[var(--zapp-border)] hover:bg-[var(--zapp-bg-elevated)] px-4 py-2 text-[13px] font-medium"
                  >
                    Clear Kill Switch
                  </button>
                </div>
              ) : (
                <p className="text-[12px] text-[var(--zapp-text-muted)]">Admin role required to change kill switch or hard limits.</p>
              )}
            </div>

            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">Evaluate Paper Order Through Python Risk Engine</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <input value={orderForm.symbol} onChange={(e) => setOrderForm({ ...orderForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <select value={orderForm.side} onChange={(e) => setOrderForm({ ...orderForm, side: e.target.value })} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]">
                  <option value="buy">Buy</option>
                  <option value="sell">Sell</option>
                </select>
                <input type="number" value={orderForm.quantity} onChange={(e) => setOrderForm({ ...orderForm, quantity: e.target.value })} placeholder="Qty" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input type="number" value={orderForm.marketPrice} onChange={(e) => setOrderForm({ ...orderForm, marketPrice: e.target.value })} placeholder="Market Price" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input type="number" value={orderForm.avgDailyVolumeUsd} onChange={(e) => setOrderForm({ ...orderForm, avgDailyVolumeUsd: e.target.value })} placeholder="ADV USD" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input type="number" value={orderForm.estimatedSlippageBps} onChange={(e) => setOrderForm({ ...orderForm, estimatedSlippageBps: e.target.value })} placeholder="Slippage bps" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <button
                  type="button"
                  onClick={() => void handleSubmitPaperOrder()}
                  className="col-span-2 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] px-4 py-2 text-[13px] font-medium text-white"
                >
                  Run Pre-Trade Risk Gate
                </button>
              </div>
              {orderResult && (
                <pre className="overflow-x-auto rounded-xl bg-[var(--zapp-bg-elevated)] p-3 text-[12px]">
                  {JSON.stringify(orderResult, null, 2)}
                </pre>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
                <h3 className="text-[14px] font-semibold mb-2">Open Paper Positions ({riskPositions.length})</h3>
                {riskPositions.length === 0 ? (
                  <p className="text-[13px] text-[var(--zapp-text-muted)]">No open positions.</p>
                ) : (
                  <div className="space-y-1.5 text-[13px]">
                    {riskPositions.map((p) => (
                      <div key={String(p.symbol)} className="flex justify-between border-b border-[var(--zapp-border)] pb-1.5">
                        <span>{String(p.symbol)} × {Number(p.quantity)}</span>
                        <span>{fmtMoney(Number(p.marketValueUsd))}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
                <h3 className="text-[14px] font-semibold mb-2">Recent Risk Orders ({riskOrders.length})</h3>
                <div className="space-y-1.5 text-[12px] max-h-60 overflow-y-auto">
                  {riskOrders.map((o) => (
                    <div key={String(o.id)} className="flex justify-between border-b border-[var(--zapp-border)] pb-1.5">
                      <span>{String(o.side).toUpperCase()} {String(o.quantity)} {String(o.symbol)}</span>
                      <span className={o.status === 'filled' ? 'text-emerald-400' : 'text-amber-400'}>{String(o.status)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'quant' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">Quantitative Analysis & Walk-Forward Backtester</h2>
              <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                Supply verified OHLCV JSON bars. This engine never fabricates market prices or trading returns.
              </p>
              <div className="flex flex-wrap gap-2">
                <input value={quantSymbol} onChange={(e) => setQuantSymbol(e.target.value.toUpperCase())} placeholder="Symbol" className="w-32 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <select value={quantAssetClass} onChange={(e) => setQuantAssetClass(e.target.value)} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]">
                  <option value="stock">Stock</option>
                  <option value="etf">ETF</option>
                  <option value="crypto">Crypto</option>
                </select>
                <select value={quantStrategy} onChange={(e) => setQuantStrategy(e.target.value as 'sma_crossover' | 'rsi_mean_reversion')} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]">
                  <option value="sma_crossover">SMA Crossover</option>
                  <option value="rsi_mean_reversion">RSI Mean Reversion</option>
                </select>
                <button type="button" onClick={() => void handleQuantAnalyze()} className="rounded-xl border border-[var(--zapp-border)] px-3 py-2 text-[13px] hover:bg-[var(--zapp-bg-elevated)]">Analyze Indicators</button>
                <button type="button" onClick={() => void handleQuantBacktest()} className="rounded-xl bg-[#1F6FFF] px-3 py-2 text-[13px] text-white">Run Backtest</button>
              </div>
              <textarea
                rows={6}
                value={barsText}
                onChange={(e) => setBarsText(e.target.value)}
                placeholder={SAMPLE_BARS_HINT}
                className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] p-3 font-mono text-[12px]"
              />
              {quantOutput && (
                <pre className="overflow-x-auto max-h-80 rounded-xl bg-[var(--zapp-bg-elevated)] p-3 text-[12px]">
                  {JSON.stringify(quantOutput, null, 2)}
                </pre>
              )}
            </div>
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <h3 className="text-[14px] font-semibold mb-2">Saved Backtests ({backtests.length})</h3>
              <div className="space-y-1.5 text-[13px]">
                {backtests.map((b) => (
                  <div key={String(b.id)} className="flex justify-between border-b border-[var(--zapp-border)] pb-1.5">
                    <span>{String(b.name)} ({String(b.dataSourceStatus)})</span>
                    <span className="text-[var(--zapp-text-secondary)]">Sharpe: {String((b.metrics as Record<string, unknown>)?.sharpeRatio ?? 0)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'security' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">Defensive Security Scanner & Threat Modeling</h2>
              <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                Authorized read-only static source review, secret hygiene check, and dependency audit confined to the workspace root.
              </p>
              <div className="flex flex-wrap gap-2">
                <input value={scanScope} onChange={(e) => setScanScope(e.target.value)} placeholder="Relative path (e.g. server/services)" className="flex-1 min-w-[200px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <select value={scanType} onChange={(e) => setScanType(e.target.value as 'sast' | 'dependencies' | 'full_defensive')} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]">
                  <option value="sast">Source Review</option>
                  <option value="dependencies">Dependency Audit</option>
                  <option value="full_defensive">Full Defensive</option>
                </select>
                <button type="button" onClick={() => void handleRunScan()} className="rounded-xl bg-[#1F6FFF] px-4 py-2 text-[13px] font-medium text-white">
                  Run Defensive Scan
                </button>
              </div>
              {activeReport && (
                <pre className="overflow-x-auto max-h-96 rounded-xl bg-[var(--zapp-bg-elevated)] p-3 text-[12px]">
                  {JSON.stringify(activeReport, null, 2)}
                </pre>
              )}
            </div>
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
              <h3 className="text-[14px] font-semibold mb-2">Scan History ({secReports.length})</h3>
              <div className="space-y-1.5 text-[13px]">
                {secReports.map((r) => (
                  <button
                    key={String(r.id)}
                    type="button"
                    onClick={async () => {
                      const detail = await autonomyApi.getSecurityReport(String(r.id));
                      setActiveReport(detail.report);
                    }}
                    className="w-full flex justify-between border-b border-[var(--zapp-border)] pb-1.5 text-left hover:text-[#1F6FFF]"
                  >
                    <span>{String(r.scanType)} — {String(r.targetScope)}</span>
                    <span className="text-[var(--zapp-text-secondary)]">
                      {String((r.summary as Record<string, unknown>)?.totalFindings ?? 0)} findings
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'memory' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">Persistent Technical Memory</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input value={memForm.title} onChange={(e) => setMemForm({ ...memForm, title: e.target.value })} placeholder="Title (e.g. SQLite WAL lock fix)" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <select value={memForm.category} onChange={(e) => setMemForm({ ...memForm, category: e.target.value })} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]">
                  <option value="architecture">Architecture</option>
                  <option value="implementation">Implementation</option>
                  <option value="decision">Decision</option>
                  <option value="bug">Bug</option>
                  <option value="solution">Solution</option>
                  <option value="test_result">Test Result</option>
                  <option value="model_performance">Model Performance</option>
                  <option value="research">Research</option>
                  <option value="improvement">Improvement</option>
                </select>
                <textarea value={memForm.content} onChange={(e) => setMemForm({ ...memForm, content: e.target.value })} placeholder="Technical details..." rows={3} className="sm:col-span-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input value={memForm.tags} onChange={(e) => setMemForm({ ...memForm, tags: e.target.value })} placeholder="Comma-separated tags" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await autonomyApi.addMemory({
                        category: memForm.category,
                        title: memForm.title,
                        content: memForm.content,
                        tags: memForm.tags.split(',').map((t) => t.trim()).filter(Boolean),
                      });
                      setMemForm({ ...memForm, title: '', content: '', tags: '' });
                      showNotice('Technical memory saved.');
                      await refresh();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Save failed.');
                    }
                  }}
                  className="rounded-xl bg-[#1F6FFF] px-4 py-2 text-[13px] font-medium text-white"
                >
                  Save Memory
                </button>
              </div>
              <div className="flex gap-2 pt-2">
                <input value={memQuery} onChange={(e) => setMemQuery(e.target.value)} placeholder="Search relevant memory..." className="flex-1 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <button
                  type="button"
                  onClick={async () => {
                    const res = await autonomyApi.retrieveMemory(memQuery);
                    setMemoryItems(res.items);
                  }}
                  className="rounded-xl border border-[var(--zapp-border)] px-4 py-2 text-[13px]"
                >
                  Retrieve
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {memoryItems.map((m) => (
                <div key={String(m.id)} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 text-[13px]">
                  <div className="flex justify-between gap-2">
                    <span className="font-semibold">{String(m.title)}</span>
                    <span className="text-[12px] text-[var(--zapp-text-secondary)]">{String(m.category)}</span>
                  </div>
                  <p className="mt-1 text-[12px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{String(m.content)}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'improvements' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold">Continuous Self-Improvement Proposals</h2>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await autonomyApi.analyzeFailures();
                    setFailureAnalysis(res.analysis);
                  }}
                  className="rounded-xl border border-[var(--zapp-border)] px-3 py-2 text-[13px] hover:bg-[var(--zapp-bg-elevated)]"
                >
                  Analyze Recurring Failures
                </button>
              </div>
              {failureAnalysis && (
                <pre className="overflow-x-auto rounded-xl bg-[var(--zapp-bg-elevated)] p-3 text-[12px]">
                  {JSON.stringify(failureAnalysis, null, 2)}
                </pre>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input value={propForm.title} onChange={(e) => setPropForm({ ...propForm, title: e.target.value })} placeholder="Proposal title" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input value={propForm.branchName} onChange={(e) => setPropForm({ ...propForm, branchName: e.target.value })} placeholder="Isolated dev branch (optional)" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <textarea value={propForm.rootCause} onChange={(e) => setPropForm({ ...propForm, rootCause: e.target.value })} placeholder="Root cause & evidence" rows={2} className="sm:col-span-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await autonomyApi.createProposal(propForm);
                      setPropForm({ title: '', category: 'reliability', rootCause: '', branchName: '' });
                      showNotice('Improvement proposal recorded (requires passing tests and admin approval).');
                      await refresh();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Proposal failed.');
                    }
                  }}
                  className="sm:col-span-2 rounded-xl bg-[#1F6FFF] px-4 py-2 text-[13px] font-medium text-white"
                >
                  Create Proposal
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {proposals.map((p) => (
                <div key={String(p.id)} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 text-[13px] space-y-2">
                  <div className="flex justify-between gap-2">
                    <span className="font-semibold">{String(p.title)}</span>
                    <span className="text-[12px] text-[var(--zapp-text-secondary)]">{String(p.status)} · {String(p.versionTag)}</span>
                  </div>
                  <p className="text-[12px] text-[var(--zapp-text-secondary)]">{String(p.rootCause)}</p>
                  {isAdmin && (
                    <div className="flex gap-2">
                      {(['approve', 'reject', 'rollback'] as const).map((dec) => (
                        <button
                          key={dec}
                          type="button"
                          onClick={async () => {
                            try {
                              await autonomyApi.decideProposal(String(p.id), dec);
                              showNotice(`Proposal marked ${dec}.`);
                              await refresh();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Action blocked.');
                            }
                          }}
                          className="rounded-lg border border-[var(--zapp-border)] px-3 py-1 text-[12px] hover:bg-[var(--zapp-bg-elevated)] capitalize"
                        >
                          {dec}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'qc' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">Independent Quality Control Scorecard</h2>
              <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                Evaluations refuse a pass verdict unless actual automated tests executed with zero failures.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <input value={qcForm.targetId} onChange={(e) => setQcForm({ ...qcForm, targetId: e.target.value })} placeholder="Target ID" className="col-span-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input type="number" value={qcForm.testsExecuted} onChange={(e) => setQcForm({ ...qcForm, testsExecuted: e.target.value })} placeholder="Tests Run" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input type="number" value={qcForm.testsPassed} onChange={(e) => setQcForm({ ...qcForm, testsPassed: e.target.value })} placeholder="Passed" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <input type="number" value={qcForm.testsFailed} onChange={(e) => setQcForm({ ...qcForm, testsFailed: e.target.value })} placeholder="Failed" className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-3 py-2 text-[13px]" />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await autonomyApi.recordQcEvaluation({
                        targetType: qcForm.targetType,
                        targetId: qcForm.targetId || 'unnamed-target',
                        scores: {
                          correctness: Number(qcForm.correctness),
                          security: Number(qcForm.security),
                          performance: Number(qcForm.performance),
                          reliability: Number(qcForm.reliability),
                          maintainability: Number(qcForm.maintainability),
                          resourceConsumption: Number(qcForm.resourceConsumption),
                          requirementsCompliance: Number(qcForm.requirementsCompliance),
                        },
                        testsExecuted: Number(qcForm.testsExecuted),
                        testsPassed: Number(qcForm.testsPassed),
                        testsFailed: Number(qcForm.testsFailed),
                      });
                      showNotice('QC evaluation recorded.');
                      await refresh();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Evaluation failed.');
                    }
                  }}
                  className="col-span-3 rounded-xl bg-[#1F6FFF] px-4 py-2 text-[13px] font-medium text-white"
                >
                  Record QC Evaluation
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {qcEvals.map((ev) => (
                <div key={String(ev.id)} className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-3 text-[13px] flex justify-between gap-2">
                  <div>
                    <p className="font-semibold">{String(ev.targetType)}: {String(ev.targetId)}</p>
                    <p className="text-[12px] text-[var(--zapp-text-secondary)]">
                      Tests: {String(ev.testsPassed)}/{String(ev.testsExecuted)} passed · {String(ev.testsFailed)} failed
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-semibold">{String(ev.overallScore)}/100</p>
                    <p className={`text-[12px] uppercase ${ev.verdict === 'pass' ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {String(ev.verdict)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
