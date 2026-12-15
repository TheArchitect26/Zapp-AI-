import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  HelpCircle,
  Layers,
  ListPlus,
  RotateCw,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { useMemo, useState } from 'react';

interface MetricsVisual {
  kind: 'metrics';
  title?: string;
  items: Array<{
    label: string;
    value: string;
    delta?: string;
    tone?: 'neutral' | 'positive' | 'warning';
  }>;
}

interface ChartVisual {
  kind: 'chart';
  chartType?: 'bar' | 'line' | 'donut';
  title?: string;
  subtitle?: string;
  unit?: string;
  series: Array<{
    label: string;
    value: number;
    color?: string;
  }>;
}

interface ComparisonVisual {
  kind: 'comparison';
  title?: string;
  options: Array<{
    name: string;
    badge?: string;
    verdict?: string;
    pros?: string[];
    cons?: string[];
  }>;
}

interface StepsVisual {
  kind: 'steps';
  title?: string;
  steps: Array<{
    step?: number | string;
    title: string;
    detail?: string;
    owner?: string;
    timeframe?: string;
    status?: 'done' | 'next' | 'pending';
  }>;
}

interface FlashcardsVisual {
  kind: 'flashcards';
  title?: string;
  cards: Array<{
    front: string;
    back: string;
    hint?: string;
  }>;
}

interface QuizVisual {
  kind: 'quiz';
  title?: string;
  questions: Array<{
    question: string;
    options: string[];
    correctIndex: number;
    explanation?: string;
  }>;
}

type ZappVisualPayload =
  | MetricsVisual
  | ChartVisual
  | ComparisonVisual
  | StepsVisual
  | FlashcardsVisual
  | QuizVisual;

const CHART_PALETTE = [
  '#2563EB', // blue-600
  '#10B981', // emerald-500
  '#F59E0B', // amber-500
  '#6366F1', // indigo-500
  '#EC4899', // pink-500
  '#14B8A6', // teal-500
];

function formatChartValue(value: number, unit?: string): string {
  const num = Number(value) || 0;
  const formatted = Math.abs(num) >= 1000
    ? num.toLocaleString('en-ZA', { maximumFractionDigits: 2 })
    : num.toLocaleString('en-ZA', { maximumFractionDigits: 2 });
  if (!unit) return formatted;
  const u = unit.trim();
  if (u === 'ZAR' || u === 'R') return `R${formatted}`;
  if (u === '%') return `${formatted}%`;
  return `${formatted} ${u}`;
}

function MetricsCard({ data }: { data: MetricsVisual }) {
  const items = Array.isArray(data.items) ? data.items.slice(0, 6) : [];
  if (items.length === 0) return null;

  return (
    <div className="my-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4">
      {data.title && (
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          <TrendingUp className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
          <span>{data.title}</span>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {items.map((item, idx) => {
          const toneClass =
            item.tone === 'positive'
              ? 'border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20'
              : item.tone === 'warning'
              ? 'border-amber-200/80 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-950/20'
              : 'border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60';
          return (
            <div key={idx} className={`rounded-lg border p-3 ${toneClass}`}>
              <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
                {item.label}
              </p>
              <p className="mt-1 font-display text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 tabular-nums">
                {item.value}
              </p>
              {item.delta && (
                <p
                  className={`mt-1 text-[11px] ${
                    item.tone === 'positive'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : item.tone === 'warning'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {item.delta}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ChartCard({ data }: { data: ChartVisual }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const series = useMemo(
    () =>
      Array.isArray(data.series)
        ? data.series
            .filter((pt) => pt && typeof pt.label === 'string' && Number.isFinite(Number(pt.value)))
            .slice(0, 12)
        : [],
    [data.series]
  );

  if (series.length === 0) return null;

  const chartType = data.chartType === 'line' || data.chartType === 'donut' ? data.chartType : 'bar';
  const maxVal = Math.max(1, ...series.map((s) => Math.max(0, Number(s.value))));
  const totalVal = Math.max(
    1,
    series.reduce((sum, s) => sum + Math.max(0, Number(s.value)), 0)
  );
  const hovered = activeIdx !== null ? series[activeIdx] : null;

  return (
    <div className="my-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
        <div>
          {data.title && (
            <h4 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {data.title}
            </h4>
          )}
          {data.subtitle && (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{data.subtitle}</p>
          )}
        </div>
        {hovered ? (
          <div className="rounded-md border border-blue-500/30 bg-blue-50/70 dark:bg-blue-950/40 px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-300 tabular-nums">
            {hovered.label}: {formatChartValue(hovered.value, data.unit)}
          </div>
        ) : data.unit ? (
          <span className="rounded bg-zinc-100 dark:bg-zinc-900 px-2 py-0.5 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
            Unit: {data.unit}
          </span>
        ) : null}
      </div>

      {chartType === 'bar' && (
        <div className="space-y-2.5">
          {series.map((pt, idx) => {
            const val = Math.max(0, Number(pt.value));
            const pct = Math.max(2, Math.round((val / maxVal) * 100));
            const color = pt.color || CHART_PALETTE[idx % CHART_PALETTE.length];
            const isActive = activeIdx === idx;
            return (
              <div
                key={idx}
                onMouseEnter={() => setActiveIdx(idx)}
                onMouseLeave={() => setActiveIdx(null)}
                className="group cursor-default"
              >
                <div className="flex items-center justify-between gap-2 text-xs mb-1">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300 truncate">
                    {pt.label}
                  </span>
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100 shrink-0">
                    {formatChartValue(val, data.unit)}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-900">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: color,
                      opacity: activeIdx === null || isActive ? 1 : 0.45,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {chartType === 'line' && (
        <div className="w-full overflow-x-auto">
          <svg
            viewBox="0 0 540 190"
            className="w-full min-w-[320px] h-44 select-none"
            role="img"
            aria-label={data.title || 'Trend line chart'}
          >
            {[0.25, 0.5, 0.75, 1].map((g) => {
              const y = 148 - g * 116;
              return (
                <line
                  key={g}
                  x1={32}
                  y1={y}
                  x2={516}
                  y2={y}
                  stroke="currentColor"
                  className="text-zinc-200 dark:text-zinc-800"
                  strokeDasharray="3 3"
                />
              );
            })}
            {(() => {
              const stepX = series.length > 1 ? 464 / (series.length - 1) : 0;
              const points = series.map((pt, idx) => {
                const x = series.length > 1 ? 42 + idx * stepX : 274;
                const y = 148 - (Math.max(0, Number(pt.value)) / maxVal) * 116;
                return { x, y, pt, idx };
              });
              const poly = points.map((p) => `${p.x},${p.y}`).join(' ');
              const areaPath =
                points.length > 1
                  ? `M ${points[0].x},148 L ${points.map((p) => `${p.x},${p.y}`).join(' L ')} L ${points[points.length - 1].x},148 Z`
                  : '';

              return (
                <>
                  {areaPath && (
                    <path d={areaPath} fill="#2563EB" fillOpacity="0.10" />
                  )}
                  {points.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="#2563EB"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={poly}
                    />
                  )}
                  {points.map(({ x, y, pt, idx }) => (
                    <g
                      key={idx}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onMouseLeave={() => setActiveIdx(null)}
                      className="cursor-pointer"
                    >
                      <circle
                        cx={x}
                        cy={y}
                        r={activeIdx === idx ? 5.5 : 4}
                        fill="#2563EB"
                        stroke="#ffffff"
                        strokeWidth="1.5"
                      />
                      <text
                        x={x}
                        y={172}
                        textAnchor="middle"
                        className="fill-zinc-500 dark:fill-zinc-400 text-[10px]"
                      >
                        {pt.label.length > 9 ? `${pt.label.slice(0, 8)}…` : pt.label}
                      </text>
                    </g>
                  ))}
                </>
              );
            })()}
          </svg>
        </div>
      )}

      {chartType === 'donut' && (
        <div className="flex flex-col sm:flex-row items-center gap-5">
          <svg
            viewBox="0 0 140 140"
            className="h-36 w-36 shrink-0"
            role="img"
            aria-label={data.title || 'Breakdown donut chart'}
          >
            {(() => {
              const r = 50;
              const cx = 70;
              const cy = 70;
              const circ = 2 * Math.PI * r;
              let offset = 0;

              return series.map((pt, idx) => {
                const val = Math.max(0, Number(pt.value));
                const dash = (val / totalVal) * circ;
                const currentOffset = offset;
                offset += dash;
                const color = pt.color || CHART_PALETTE[idx % CHART_PALETTE.length];
                return (
                  <circle
                    key={idx}
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill="transparent"
                    stroke={color}
                    strokeWidth={activeIdx === idx ? 20 : 16}
                    strokeDasharray={`${dash} ${circ - dash}`}
                    strokeDashoffset={-currentOffset}
                    transform={`rotate(-90 ${cx} ${cy})`}
                    opacity={activeIdx === null || activeIdx === idx ? 1 : 0.45}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onMouseLeave={() => setActiveIdx(null)}
                    className="cursor-pointer transition-all"
                  />
                );
              });
            })()}
            <text
              x="70"
              y="68"
              textAnchor="middle"
              className="fill-zinc-500 dark:fill-zinc-400 text-[9px] uppercase"
            >
              Total
            </text>
            <text
              x="70"
              y="82"
              textAnchor="middle"
              className="fill-zinc-900 dark:fill-zinc-100 text-[11px] font-semibold font-mono"
            >
              {formatChartValue(totalVal, data.unit)}
            </text>
          </svg>

          <div className="flex-1 w-full space-y-1.5">
            {series.map((pt, idx) => {
              const val = Math.max(0, Number(pt.value));
              const pct = Math.round((val / totalVal) * 100);
              const color = pt.color || CHART_PALETTE[idx % CHART_PALETTE.length];
              return (
                <div
                  key={idx}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseLeave={() => setActiveIdx(null)}
                  className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-zinc-100/70 dark:hover:bg-zinc-900/70"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    <span className="truncate text-zinc-700 dark:text-zinc-300">{pt.label}</span>
                  </span>
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100 shrink-0">
                    {formatChartValue(val, data.unit)} ({pct}%)
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ComparisonCard({ data }: { data: ComparisonVisual }) {
  const options = Array.isArray(data.options) ? data.options.slice(0, 4) : [];
  if (options.length === 0) return null;

  return (
    <div className="my-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4">
      {data.title && (
        <h4 className="mb-3 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {data.title}
        </h4>
      )}
      <div className={`grid grid-cols-1 ${options.length >= 2 ? 'md:grid-cols-2' : ''} ${options.length >= 3 ? 'xl:grid-cols-3' : ''} gap-3`}>
        {options.map((opt, idx) => (
          <div
            key={idx}
            className="flex flex-col justify-between rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3.5"
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <p className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {opt.name}
                </p>
                {opt.badge && (
                  <span className="rounded bg-blue-600/10 px-2 py-0.5 text-[11px] font-medium text-blue-600 dark:text-blue-400 shrink-0">
                    {opt.badge}
                  </span>
                )}
              </div>
              {opt.verdict && (
                <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">{opt.verdict}</p>
              )}

              {Array.isArray(opt.pros) && opt.pros.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {opt.pros.map((pro, pIdx) => (
                    <li key={pIdx} className="flex items-start gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                      <Check className="h-3.5 w-3.5 text-emerald-500 mt-0.5 shrink-0" />
                      <span>{pro}</span>
                    </li>
                  ))}
                </ul>
              )}

              {Array.isArray(opt.cons) && opt.cons.length > 0 && (
                <ul className="mt-2.5 space-y-1.5 border-t border-zinc-200/70 dark:border-zinc-800 pt-2">
                  {opt.cons.map((con, cIdx) => (
                    <li key={cIdx} className="flex items-start gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                      <AlertCircle className="h-3.5 w-3.5 text-amber-500 mt-0.5 shrink-0" />
                      <span>{con}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function StepsCard({
  data,
  onAddVisualTasks,
}: {
  data: StepsVisual;
  onAddVisualTasks?: (steps: Array<{ title: string; owner?: string; timeframe?: string }>) => Promise<void> | void;
}) {
  const [added, setAdded] = useState(false);
  const [adding, setAdding] = useState(false);
  const steps = Array.isArray(data.steps) ? data.steps.slice(0, 12) : [];
  if (steps.length === 0) return null;

  const handleImportTasks = async () => {
    if (!onAddVisualTasks || adding || added) return;
    setAdding(true);
    try {
      await onAddVisualTasks(
        steps.map((s) => ({
          title: s.title,
          owner: s.owner,
          timeframe: s.timeframe,
        }))
      );
      setAdded(true);
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="my-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {data.title && (
          <h4 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {data.title}
          </h4>
        )}
        {onAddVisualTasks && (
          <button
            type="button"
            onClick={() => void handleImportTasks()}
            disabled={adding || added}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 disabled:opacity-60 transition-colors"
          >
            {added ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> : <ListPlus className="h-3.5 w-3.5" />}
            <span>{added ? 'Added to Tasks' : adding ? 'Adding...' : 'Save to Tasks'}</span>
          </button>
        )}
      </div>

      <div className="space-y-3">
        {steps.map((st, idx) => {
          const isDone = st.status === 'done';
          const isNext = st.status === 'next';
          return (
            <div key={idx} className="relative flex gap-3">
              <div className="flex flex-col items-center">
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-mono font-semibold ${
                    isDone
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/40'
                      : isNext
                      ? 'bg-blue-600 text-white'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700'
                  }`}
                >
                  {isDone ? <Check className="h-3.5 w-3.5" /> : st.step ?? idx + 1}
                </span>
                {idx < steps.length - 1 && (
                  <span className="mt-1 h-full w-px bg-zinc-200 dark:bg-zinc-800" />
                )}
              </div>

              <div className="flex-1 pb-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {st.title}
                  </p>
                  {st.timeframe && (
                    <span className="inline-flex items-center gap-1 rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[11px] font-mono text-zinc-600 dark:text-zinc-300">
                      <Clock className="h-2.5 w-2.5" />
                      {st.timeframe}
                    </span>
                  )}
                  {st.owner && (
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Owner: {st.owner}
                    </span>
                  )}
                </div>
                {st.detail && (
                  <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {st.detail}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FlashcardsCard({ data }: { data: FlashcardsVisual }) {
  const cards = Array.isArray(data.cards) ? data.cards.slice(0, 20) : [];
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [mastered, setMastered] = useState<Record<number, boolean>>({});

  if (cards.length === 0) return null;
  const current = cards[index] || cards[0];
  const masteredCount = Object.values(mastered).filter(Boolean).length;

  return (
    <div className="my-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h4 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {data.title || 'Study Flashcards'}
          </h4>
        </div>
        <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
          {index + 1} / {cards.length} · Mastered {masteredCount}
        </span>
      </div>

      <button
        type="button"
        onClick={() => setFlipped((f) => !f)}
        className={`w-full min-h-[128px] rounded-lg border p-5 text-left transition-colors ${
          flipped
            ? 'border-blue-500/40 bg-blue-50/50 dark:bg-blue-950/25'
            : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/60 hover:border-blue-500/40'
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-2">
          <span>{flipped ? 'Answer' : 'Prompt — click to flip'}</span>
          <RotateCw className="h-3.5 w-3.5" />
        </div>
        <p className="text-sm sm:text-[15px] font-medium text-zinc-900 dark:text-zinc-100 leading-relaxed">
          {flipped ? current.back : current.front}
        </p>
        {!flipped && current.hint && (
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            Hint: {current.hint}
          </p>
        )}
      </button>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setFlipped(false);
              setIndex((i) => (i - 1 + cards.length) % cards.length);
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label="Previous card"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setFlipped(false);
              setIndex((i) => (i + 1) % cards.length);
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label="Next card"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setMastered((prev) => ({ ...prev, [index]: !prev[index] }))}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
            mastered[index]
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          <Check className="h-3.5 w-3.5" />
          <span>{mastered[index] ? 'Mastered' : 'Mark mastered'}</span>
        </button>
      </div>
    </div>
  );
}

function QuizCard({ data }: { data: QuizVisual }) {
  const questions = Array.isArray(data.questions) ? data.questions.slice(0, 10) : [];
  const [answers, setAnswers] = useState<Record<number, number>>({});

  if (questions.length === 0) return null;
  const answeredCount = Object.keys(answers).length;
  const correctCount = questions.reduce(
    (sum, q, idx) => (answers[idx] === q.correctIndex ? sum + 1 : sum),
    0
  );

  return (
    <div className="my-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HelpCircle className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h4 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {data.title || 'Knowledge Check'}
          </h4>
        </div>
        <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
          Score {correctCount}/{answeredCount || questions.length}
        </span>
      </div>

      {questions.map((q, qIdx) => {
        const chosen = answers[qIdx];
        const hasAnswered = chosen !== undefined;
        return (
          <div
            key={qIdx}
            className="rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/40 p-3.5 space-y-2.5"
          >
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {qIdx + 1}. {q.question}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {q.options.map((opt, oIdx) => {
                const isSelected = chosen === oIdx;
                const isRight = oIdx === q.correctIndex;
                let btnCls =
                  'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] text-zinc-700 dark:text-zinc-300 hover:border-blue-500/60';
                if (hasAnswered) {
                  if (isRight) {
                    btnCls =
                      'border-emerald-500/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200';
                  } else if (isSelected) {
                    btnCls =
                      'border-red-500/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200';
                  }
                }
                return (
                  <button
                    key={oIdx}
                    type="button"
                    onClick={() =>
                      setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }))
                    }
                    className={`rounded-md border px-3 py-2 text-left text-xs transition-colors ${btnCls}`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
            {hasAnswered && q.explanation && (
              <p className="text-xs text-zinc-600 dark:text-zinc-400 border-t border-zinc-200/70 dark:border-zinc-800 pt-2">
                {q.explanation}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function RichVisualBlock({
  rawJson,
  isStreaming,
  onAddVisualTasks,
}: {
  rawJson: string;
  isStreaming?: boolean;
  onAddVisualTasks?: (steps: Array<{ title: string; owner?: string; timeframe?: string }>) => Promise<void> | void;
}) {
  const parsed = useMemo<ZappVisualPayload | null>(() => {
    try {
      const obj = JSON.parse(rawJson.trim()) as ZappVisualPayload;
      if (!obj || typeof obj !== 'object' || !('kind' in obj)) return null;
      return obj;
    } catch {
      return null;
    }
  }, [rawJson]);

  if (!parsed) {
    if (isStreaming) {
      return (
        <div className="my-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-4 animate-pulse">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <Sparkles className="h-3.5 w-3.5 text-blue-500" />
            <span>Building interactive visual...</span>
          </div>
          <div className="mt-3 h-16 rounded-lg bg-zinc-100 dark:bg-zinc-900" />
        </div>
      );
    }
    return null;
  }

  switch (parsed.kind) {
    case 'metrics':
      return <MetricsCard data={parsed} />;
    case 'chart':
      return <ChartCard data={parsed} />;
    case 'comparison':
      return <ComparisonCard data={parsed} />;
    case 'steps':
      return <StepsCard data={parsed} onAddVisualTasks={onAddVisualTasks} />;
    case 'flashcards':
      return <FlashcardsCard data={parsed} />;
    case 'quiz':
      return <QuizCard data={parsed} />;
    default:
      return null;
  }
}

export function FollowUpActionsBlock({
  rawJson,
  isStreaming,
  onSelectPrompt,
}: {
  rawJson: string;
  isStreaming?: boolean;
  onSelectPrompt?: (prompt: string) => void;
}) {
  const items = useMemo<Array<{ label: string; prompt: string }>>(() => {
    try {
      const parsed = JSON.parse(rawJson.trim()) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .slice(0, 4)
        .map((entry) => {
          if (typeof entry === 'string' && entry.trim()) {
            return { label: entry.trim(), prompt: entry.trim() };
          }
          if (entry && typeof entry === 'object') {
            const obj = entry as { label?: string; prompt?: string };
            const label = (obj.label || obj.prompt || '').trim();
            const prompt = (obj.prompt || obj.label || '').trim();
            if (label && prompt) return { label, prompt };
          }
          return null;
        })
        .filter((x): x is { label: string; prompt: string } => Boolean(x));
    } catch {
      return [];
    }
  }, [rawJson]);

  if (items.length === 0) {
    if (isStreaming) return null;
    return null;
  }

  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {items.map((item, idx) => (
        <button
          key={idx}
          type="button"
          disabled={!onSelectPrompt}
          onClick={() => onSelectPrompt?.(item.prompt)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 transition-colors text-left"
        >
          <span>{item.label}</span>
          <ArrowRight className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      ))}
    </div>
  );
}
