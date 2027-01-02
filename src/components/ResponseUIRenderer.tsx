import {
  AlertCircle,
  ArrowDownUp,
  ArrowRight,
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Copy,
  Download,
  Droplets,
  ExternalLink,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  ListPlus,
  MapPin,
  RotateCw,
  Search,
  Sigma,
  Sun,
  TrendingUp,
  Wind,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  AccordionSectionBlock,
  CalendarDashboardBlock,
  ChartBlock,
  ChecklistBlock,
  ComparisonTableBlock,
  FinanceDashboardBlock,
  FlashcardsBlock,
  LocationCardBlock,
  MathFormulaBlock,
  MediaGalleryBlock,
  MetricGridBlock,
  QuizBlock,
  ResponseUIBlock,
  ResponseUIEnvelope,
  TimelineBlock,
  WeatherDashboardBlock,
  WeatherIconKind,
} from '../types';

const CHART_PALETTE = ['#1F6FFF', '#10B981', '#F59E0B', '#6366F1', '#EC4899', '#14B8A6'];

function formatChartValue(value: number, unit?: string): string {
  const num = Number(value) || 0;
  const formatted = num.toLocaleString('en-ZA', { maximumFractionDigits: 2 });
  if (!unit) return formatted;
  const u = unit.trim();
  if (u === 'ZAR' || u === 'R') return `R${formatted}`;
  if (u === 'USD' || u === '$') return `$${formatted}`;
  if (u === '%') return `${formatted}%`;
  return `${formatted} ${u}`;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escapeCell = (val: string | number) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename.toLowerCase().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'zapp-export'}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function MetricGridCard({ block }: { block: MetricGridBlock }) {
  if (!block.items || block.items.length === 0) return null;
  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
      {block.title && (
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--zapp-text-muted)]">
          <TrendingUp className="h-3.5 w-3.5 text-[#1F6FFF]" />
          <span>{block.title}</span>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {block.items.map((item, idx) => {
          const deltaTone =
            item.tone === 'positive'
              ? 'text-emerald-600 dark:text-emerald-400'
              : item.tone === 'warning'
              ? 'text-amber-600 dark:text-amber-400'
              : item.tone === 'negative'
              ? 'text-red-600 dark:text-red-400'
              : 'text-[var(--zapp-text-secondary)]';
          return (
            <div
              key={idx}
              className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/60 p-3"
            >
              <p className="text-[11px] font-medium text-[var(--zapp-text-muted)] truncate">{item.label}</p>
              <p className="mt-1 font-display text-lg font-semibold tracking-tight text-[var(--zapp-text-primary)] font-mono tabular-nums">
                {item.value}
              </p>
              {item.delta && <p className={`mt-1 text-[11px] ${deltaTone}`}>{item.delta}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function InteractiveChartCard({ block }: { block: ChartBlock }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const series = useMemo(
    () =>
      (block.series || [])
        .filter((pt) => pt && typeof pt.label === 'string' && Number.isFinite(Number(pt.value)))
        .slice(0, 14),
    [block.series]
  );

  if (series.length === 0) return null;
  const chartType = block.chartType === 'line' || block.chartType === 'donut' ? block.chartType : 'bar';
  const maxVal = Math.max(1, ...series.map((s) => Math.max(0, Number(s.value))));
  const totalVal = Math.max(
    1,
    series.reduce((sum, s) => sum + Math.max(0, Number(s.value)), 0)
  );
  const activePoint = activeIdx !== null ? series[activeIdx] : null;

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {block.title && (
            <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{block.title}</h4>
          )}
          {block.subtitle && <p className="text-xs text-[var(--zapp-text-secondary)]">{block.subtitle}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activePoint ? (
            <span className="text-xs font-mono font-medium text-[#1F6FFF] tabular-nums">
              {activePoint.label}: {formatChartValue(activePoint.value, block.unit)}
            </span>
          ) : block.unit ? (
            <span className="text-[11px] font-mono text-[var(--zapp-text-muted)]">{block.unit}</span>
          ) : null}
          <button
            type="button"
            onClick={() =>
              downloadCsvFile(
                block.title || 'chart-data',
                ['Label', block.unit ? `Value (${block.unit})` : 'Value'],
                series.map((s) => [s.label, s.value])
              )
            }
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2 py-1 text-[11px] font-medium text-[var(--zapp-text-secondary)] hover:border-[#1F6FFF]/60 hover:text-[var(--zapp-text-primary)] transition-colors"
            title="Download chart data as CSV"
          >
            <Download className="h-3 w-3" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {chartType === 'bar' && (
        <div className="space-y-2.5">
          {series.map((pt, idx) => {
            const val = Math.max(0, Number(pt.value));
            const pct = Math.max(2, Math.round((val / maxVal) * 100));
            const color = pt.color || CHART_PALETTE[idx % CHART_PALETTE.length];
            const isActive = activeIdx === idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setActiveIdx(isActive ? null : idx)}
                onMouseEnter={() => setActiveIdx(idx)}
                onMouseLeave={() => setActiveIdx(null)}
                className="block w-full text-left"
              >
                <div className="flex items-center justify-between gap-2 text-xs mb-1">
                  <span className="font-medium text-[var(--zapp-text-primary)] truncate">{pt.label}</span>
                  <span className="font-mono tabular-nums text-[var(--zapp-text-secondary)] shrink-0">
                    {formatChartValue(val, block.unit)}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--zapp-bg-elevated)]">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: color,
                      opacity: activeIdx === null || isActive ? 1 : 0.45,
                    }}
                  />
                </div>
              </button>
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
            aria-label={block.title || 'Trend line chart'}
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
              const points = series.map((pt, idx) => ({
                x: series.length > 1 ? 42 + idx * stepX : 274,
                y: 148 - (Math.max(0, Number(pt.value)) / maxVal) * 116,
                pt,
                idx,
              }));
              const poly = points.map((p) => `${p.x},${p.y}`).join(' ');
              const areaPath =
                points.length > 1
                  ? `M ${points[0].x},148 L ${points.map((p) => `${p.x},${p.y}`).join(' L ')} L ${points[points.length - 1].x},148 Z`
                  : '';

              return (
                <>
                  {areaPath && <path d={areaPath} fill="#1F6FFF" fillOpacity="0.12" />}
                  {points.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="#1F6FFF"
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
                      onClick={() => setActiveIdx(idx)}
                      onMouseLeave={() => setActiveIdx(null)}
                      className="cursor-pointer"
                    >
                      <circle
                        cx={x}
                        cy={y}
                        r={activeIdx === idx ? 5.5 : 4}
                        fill="#1F6FFF"
                        stroke="#ffffff"
                        strokeWidth="1.5"
                      />
                      <text x={x} y={172} textAnchor="middle" className="fill-zinc-500 dark:fill-zinc-400 text-[10px]">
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
            aria-label={block.title || 'Breakdown donut chart'}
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
            <text x="70" y="68" textAnchor="middle" className="fill-zinc-500 dark:fill-zinc-400 text-[9px] uppercase">
              Total
            </text>
            <text
              x="70"
              y="82"
              textAnchor="middle"
              className="fill-zinc-900 dark:fill-zinc-100 text-[11px] font-semibold font-mono"
            >
              {formatChartValue(totalVal, block.unit)}
            </text>
          </svg>
          <div className="flex-1 w-full space-y-1.5">
            {series.map((pt, idx) => {
              const val = Math.max(0, Number(pt.value));
              const pct = Math.round((val / totalVal) * 100);
              const color = pt.color || CHART_PALETTE[idx % CHART_PALETTE.length];
              return (
                <button
                  key={idx}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseLeave={() => setActiveIdx(null)}
                  onClick={() => setActiveIdx(activeIdx === idx ? null : idx)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-[var(--zapp-bg-elevated)] text-left"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ backgroundColor: color }} />
                    <span className="truncate text-[var(--zapp-text-primary)]">{pt.label}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[var(--zapp-text-secondary)] shrink-0">
                    {formatChartValue(val, block.unit)} ({pct}%)
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function ComparisonTableCard({ block }: { block: ComparisonTableBlock }) {
  const [search, setSearch] = useState('');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedOption, setSelectedOption] = useState<number | null>(null);

  const columns = block.columns || [];
  const rows = block.rows || [];
  const options = block.options || [];

  const filteredSortedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) => r.some((cell) => String(cell).toLowerCase().includes(q)))
      : [...rows];
    if (sortCol === null) return filtered;
    return filtered.sort((a, b) => {
      const av = String(a[sortCol] ?? '');
      const bv = String(b[sortCol] ?? '');
      const an = Number(av.replace(/[,$\sR%]/g, ''));
      const bn = Number(bv.replace(/[,$\sR%]/g, ''));
      const cmp =
        Number.isFinite(an) && Number.isFinite(bn) && av.trim() !== '' && bv.trim() !== ''
          ? an - bn
          : av.localeCompare(bv);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [rows, search, sortCol, sortDir]);

  if (columns.length === 0 && options.length === 0) return null;

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {block.title && (
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{block.title}</h4>
        )}
        <div className="flex items-center gap-2 ml-auto">
          {rows.length > 4 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--zapp-text-muted)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter rows..."
                aria-label="Filter comparison rows"
                className="h-8 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] pl-8 pr-2.5 text-xs text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
              />
            </div>
          )}
          {columns.length > 0 && rows.length > 0 && (
            <button
              type="button"
              onClick={() => downloadCsvFile(block.title || 'comparison-table', columns, filteredSortedRows)}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--zapp-text-secondary)] hover:border-[#1F6FFF]/60 hover:text-[var(--zapp-text-primary)] transition-colors"
            >
              <Download className="h-3 w-3" />
              <span>CSV</span>
            </button>
          )}
        </div>
      </div>

      {options.length > 0 && (
        <div className={`grid grid-cols-1 ${options.length >= 2 ? 'md:grid-cols-2' : ''} ${options.length >= 3 ? 'xl:grid-cols-3' : ''} gap-3`}>
          {options.map((opt, idx) => {
            const isPicked = selectedOption === idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setSelectedOption(isPicked ? null : idx)}
                className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition-colors ${
                  isPicked
                    ? 'border-[#1F6FFF] bg-[#1F6FFF]/8'
                    : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/50 hover:border-[#1F6FFF]/45'
                }`}
              >
                <div className="w-full">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{opt.name}</p>
                    {opt.badge && (
                      <span className="text-[11px] font-semibold text-[#1F6FFF] shrink-0">{opt.badge}</span>
                    )}
                  </div>
                  {opt.verdict && <p className="mt-1.5 text-xs text-[var(--zapp-text-secondary)]">{opt.verdict}</p>}
                  {opt.pros && opt.pros.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {opt.pros.map((pro, pIdx) => (
                        <li key={pIdx} className="flex items-start gap-1.5 text-xs text-[var(--zapp-text-primary)]">
                          <Check className="h-3.5 w-3.5 text-emerald-500 mt-0.5 shrink-0" />
                          <span>{pro}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {opt.cons && opt.cons.length > 0 && (
                    <ul className="mt-2.5 space-y-1.5 border-t border-[var(--zapp-border)] pt-2">
                      {opt.cons.map((con, cIdx) => (
                        <li key={cIdx} className="flex items-start gap-1.5 text-xs text-[var(--zapp-text-secondary)]">
                          <AlertCircle className="h-3.5 w-3.5 text-amber-500 mt-0.5 shrink-0" />
                          <span>{con}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {columns.length > 0 && filteredSortedRows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-[var(--zapp-border)]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-muted)]">
              <tr>
                {columns.map((col, cIdx) => (
                  <th key={cIdx} className="px-3.5 py-2.5 font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortCol === cIdx) {
                          setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                        } else {
                          setSortCol(cIdx);
                          setSortDir('asc');
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-[var(--zapp-text-primary)]"
                    >
                      <span>{col}</span>
                      <ArrowDownUp className="h-3 w-3 opacity-60" />
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--zapp-border)]">
              {filteredSortedRows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-[var(--zapp-bg-elevated)]/40">
                  {columns.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className={`px-3.5 py-2.5 ${
                        cIdx === 0
                          ? 'font-medium text-[var(--zapp-text-primary)]'
                          : 'text-[var(--zapp-text-secondary)] font-mono tabular-nums'
                      }`}
                    >
                      {row[cIdx] ?? '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function WeatherGlyph({ icon, className }: { icon?: WeatherIconKind; className?: string }) {
  switch (icon) {
    case 'sun':
      return <Sun className={`${className || 'h-6 w-6'} text-amber-400`} />;
    case 'partly_cloudy':
      return <CloudSun className={`${className || 'h-6 w-6'} text-amber-300`} />;
    case 'rain':
      return <CloudRain className={`${className || 'h-6 w-6'} text-blue-400`} />;
    case 'storm':
      return <CloudLightning className={`${className || 'h-6 w-6'} text-indigo-400`} />;
    case 'wind':
      return <Wind className={`${className || 'h-6 w-6'} text-cyan-400`} />;
    case 'fog':
      return <CloudFog className={`${className || 'h-6 w-6'} text-zinc-400`} />;
    case 'snow':
      return <CloudSnow className={`${className || 'h-6 w-6'} text-sky-300`} />;
    default:
      return <Cloud className={`${className || 'h-6 w-6'} text-zinc-400`} />;
  }
}

function WeatherDashboardCard({ block }: { block: WeatherDashboardBlock }) {
  const [selectedDayIdx, setSelectedDayIdx] = useState(0);
  const forecast = block.forecast || [];
  const activeForecast = forecast[selectedDayIdx];

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]">
            <WeatherGlyph icon={block.icon} className="h-7 w-7" />
          </div>
          <div>
            <h4 className="font-display text-base font-semibold text-[var(--zapp-text-primary)]">{block.location}</h4>
            <p className="text-xs text-[var(--zapp-text-secondary)]">{block.condition}</p>
          </div>
        </div>
        {block.temperatureC !== undefined && (
          <div className="text-right">
            <div className="font-display text-3xl font-semibold tracking-tight font-mono tabular-nums text-[var(--zapp-text-primary)]">
              {block.temperatureC}°C
            </div>
            {block.feelsLikeC !== undefined && (
              <div className="text-[11px] font-mono tabular-nums text-[var(--zapp-text-muted)]">
                Feels like {block.feelsLikeC}°C
              </div>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
        {block.humidityPct !== undefined && (
          <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/60 p-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--zapp-text-muted)]">
              <Droplets className="h-3.5 w-3.5 text-[#1F6FFF]" />
              <span>Humidity</span>
            </div>
            <p className="mt-1 font-mono font-semibold tabular-nums text-[var(--zapp-text-primary)]">
              {block.humidityPct}%
            </p>
          </div>
        )}
        {block.windKph !== undefined && (
          <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/60 p-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--zapp-text-muted)]">
              <Wind className="h-3.5 w-3.5 text-[#1F6FFF]" />
              <span>Wind</span>
            </div>
            <p className="mt-1 font-mono font-semibold tabular-nums text-[var(--zapp-text-primary)]">
              {block.windKph} km/h
            </p>
          </div>
        )}
        {block.precipitationChancePct !== undefined && (
          <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/60 p-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--zapp-text-muted)]">
              <CloudRain className="h-3.5 w-3.5 text-[#1F6FFF]" />
              <span>Rain Chance</span>
            </div>
            <p className="mt-1 font-mono font-semibold tabular-nums text-[var(--zapp-text-primary)]">
              {block.precipitationChancePct}%
            </p>
          </div>
        )}
        {block.uvIndex && (
          <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/60 p-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--zapp-text-muted)]">
              <Sun className="h-3.5 w-3.5 text-amber-400" />
              <span>UV Index</span>
            </div>
            <p className="mt-1 font-mono font-semibold tabular-nums text-[var(--zapp-text-primary)]">{block.uvIndex}</p>
          </div>
        )}
      </div>

      {forecast.length > 0 && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2">
            {forecast.map((f, idx) => {
              const selected = selectedDayIdx === idx;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedDayIdx(idx)}
                  className={`flex flex-col items-center gap-1.5 rounded-xl border p-2.5 text-center transition-colors ${
                    selected
                      ? 'border-[#1F6FFF] bg-[#1F6FFF]/10'
                      : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/40 hover:border-[#1F6FFF]/40'
                  }`}
                >
                  <span className="text-xs font-semibold text-[var(--zapp-text-primary)]">{f.day}</span>
                  <WeatherGlyph icon={f.icon} className="h-5 w-5" />
                  <span className="font-mono text-xs tabular-nums text-[var(--zapp-text-primary)]">
                    {f.highC}° / <span className="text-[var(--zapp-text-muted)]">{f.lowC}°</span>
                  </span>
                </button>
              );
            })}
          </div>
          {activeForecast && (
            <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/50 px-3 py-2 text-xs text-[var(--zapp-text-secondary)] flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong className="text-[var(--zapp-text-primary)]">{activeForecast.day}:</strong>{' '}
                {activeForecast.condition}
              </span>
              <span className="font-mono tabular-nums">
                High {activeForecast.highC}°C · Low {activeForecast.lowC}°C
                {activeForecast.precipPct !== undefined ? ` · Rain ${activeForecast.precipPct}%` : ''}
              </span>
            </div>
          )}
        </div>
      )}

      {block.observationNote && (
        <p className="text-[11px] text-[var(--zapp-text-muted)]">{block.observationNote}</p>
      )}
    </section>
  );
}

function FinanceDashboardCard({ block }: { block: FinanceDashboardBlock }) {
  const [filterKind, setFilterKind] = useState<'all' | 'income' | 'expense' | 'balance' | 'projection'>('all');
  const lineItems = useMemo(() => block.lineItems || [], [block.lineItems]);
  const filteredItems = useMemo(
    () => (filterKind === 'all' ? lineItems : lineItems.filter((li) => (li.kind || 'expense') === filterKind)),
    [lineItems, filterKind]
  );

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">
            {block.title || 'Financial Summary'}
          </h4>
          {block.currency && (
            <p className="text-[11px] font-mono text-[var(--zapp-text-muted)]">Currency: {block.currency}</p>
          )}
        </div>
        {lineItems.length > 0 && (
          <button
            type="button"
            onClick={() =>
              downloadCsvFile(
                block.title || 'financial-ledger',
                ['Item', 'Category', 'Type', 'Amount'],
                filteredItems.map((li) => [li.label, li.category || '', li.kind || 'expense', li.amount])
              )
            }
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--zapp-text-secondary)] hover:border-[#1F6FFF]/60 hover:text-[var(--zapp-text-primary)] transition-colors"
          >
            <Download className="h-3 w-3" />
            <span>Export CSV</span>
          </button>
        )}
      </div>

      {block.summaryMetrics.length > 0 && (
        <MetricGridCard block={{ kind: 'metric_grid', items: block.summaryMetrics }} />
      )}

      {lineItems.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'income', 'expense', 'balance', 'projection'] as const).map((kindOpt) => (
              <button
                key={kindOpt}
                type="button"
                onClick={() => setFilterKind(kindOpt)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium capitalize transition-colors ${
                  filterKind === kindOpt
                    ? 'border-[#1F6FFF] bg-[#1F6FFF]/12 text-[#1F6FFF]'
                    : 'border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]'
                }`}
              >
                {kindOpt}
              </button>
            ))}
          </div>
          <div className="divide-y divide-[var(--zapp-border)] rounded-xl border border-[var(--zapp-border)]">
            {filteredItems.map((li, idx) => (
              <div key={idx} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <p className="font-medium text-[var(--zapp-text-primary)] truncate">{li.label}</p>
                  <p className="text-[11px] text-[var(--zapp-text-muted)]">
                    {[li.category, li.kind].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span
                  className={`font-mono font-semibold tabular-nums shrink-0 ${
                    li.kind === 'income'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : li.kind === 'expense'
                      ? 'text-[var(--zapp-text-primary)]'
                      : 'text-[#1F6FFF]'
                  }`}
                >
                  {li.amount}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {block.chartSeries && block.chartSeries.length > 0 && (
        <InteractiveChartCard
          block={{
            kind: 'chart',
            chartType: 'donut',
            title: 'Allocation Breakdown',
            unit: block.currency || 'ZAR',
            series: block.chartSeries,
          }}
        />
      )}
    </section>
  );
}

function InteractiveChecklistCard({
  block,
  storageKey,
  onAddVisualTasks,
}: {
  block: ChecklistBlock;
  storageKey: string;
  onAddVisualTasks?: (steps: Array<{ title: string; owner?: string; timeframe?: string }>) => Promise<void> | void;
}) {
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const st of block.steps) {
      initial[st.id] = Boolean(st.completed || st.status === 'done');
    }
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved) {
        return { ...initial, ...(JSON.parse(saved) as Record<string, boolean>) };
      }
    } catch {
      // ignore localStorage access failures
    }
    return initial;
  });
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(false);

  const toggleStep = (stepId: string) => {
    setCheckedMap((prev) => {
      const next = { ...prev, [stepId]: !prev[stepId] };
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota failures
      }
      return next;
    });
  };

  const doneCount = block.steps.filter((s) => checkedMap[s.id]).length;
  const pct = block.steps.length > 0 ? Math.round((doneCount / block.steps.length) * 100) : 0;

  const handleSaveToTasks = async () => {
    if (!onAddVisualTasks || adding || added) return;
    setAdding(true);
    try {
      await onAddVisualTasks(
        block.steps.map((s) => ({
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
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">
            {block.title || 'Action Plan Checklist'}
          </h4>
          <p className="text-[11px] font-mono tabular-nums text-[var(--zapp-text-muted)]">
            {doneCount} / {block.steps.length} completed ({pct}%)
          </p>
        </div>
        {onAddVisualTasks && (
          <button
            type="button"
            disabled={adding || added}
            onClick={() => void handleSaveToTasks()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-xs font-medium text-[var(--zapp-text-primary)] hover:border-[#1F6FFF]/60 disabled:opacity-60 transition-colors"
          >
            {added ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> : <ListPlus className="h-3.5 w-3.5 text-[#1F6FFF]" />}
            <span>{added ? 'Saved to Tasks' : adding ? 'Saving...' : 'Save to Tasks'}</span>
          </button>
        )}
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--zapp-bg-elevated)]">
        <div className="h-full rounded-full bg-[#1F6FFF] transition-all duration-300" style={{ width: `${pct}%` }} />
      </div>

      <div className="space-y-2">
        {block.steps.map((st, idx) => {
          const isChecked = Boolean(checkedMap[st.id]);
          return (
            <button
              key={st.id || idx}
              type="button"
              onClick={() => toggleStep(st.id)}
              aria-pressed={isChecked}
              className="flex w-full min-h-[44px] items-start gap-3 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/40 p-3 text-left hover:border-[#1F6FFF]/45 transition-colors"
            >
              <span
                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                  isChecked
                    ? 'border-[#1F6FFF] bg-[#1F6FFF] text-white'
                    : 'border-[var(--zapp-border-strong)] bg-[var(--zapp-bg-surface)]'
                }`}
              >
                {isChecked && <Check className="h-3.5 w-3.5" />}
              </span>
              <span className="flex-1 min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span
                    className={`text-sm font-medium ${
                      isChecked ? 'line-through text-[var(--zapp-text-muted)]' : 'text-[var(--zapp-text-primary)]'
                    }`}
                  >
                    {st.title}
                  </span>
                  {st.timeframe && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--zapp-text-muted)]">
                      <Clock className="h-3 w-3" />
                      {st.timeframe}
                    </span>
                  )}
                  {st.owner && <span className="text-[11px] text-[var(--zapp-text-muted)]">· {st.owner}</span>}
                </span>
                {st.detail && (
                  <span className="mt-1 block text-xs leading-relaxed text-[var(--zapp-text-secondary)]">
                    {st.detail}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function TimelineCard({ block }: { block: TimelineBlock }) {
  if (!block.items || block.items.length === 0) return null;
  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
      {block.title && (
        <h4 className="mb-3 font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{block.title}</h4>
      )}
      <div className="space-y-3">
        {block.items.map((item, idx) => (
          <div key={idx} className="flex gap-3">
            <div className="flex flex-col items-center">
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-mono font-semibold ${
                  item.status === 'done'
                    ? 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/40'
                    : item.status === 'active'
                    ? 'bg-[#1F6FFF] text-white'
                    : 'bg-[var(--zapp-bg-elevated)] text-[var(--zapp-text-secondary)] border border-[var(--zapp-border)]'
                }`}
              >
                {item.status === 'done' ? <Check className="h-3.5 w-3.5" /> : idx + 1}
              </span>
              {idx < block.items.length - 1 && <span className="mt-1 h-full w-px bg-[var(--zapp-border)]" />}
            </div>
            <div className="flex-1 pb-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-mono uppercase text-[#1F6FFF]">{item.phase}</span>
                <span className="text-sm font-medium text-[var(--zapp-text-primary)]">{item.title}</span>
              </div>
              {item.detail && <p className="mt-1 text-xs text-[var(--zapp-text-secondary)]">{item.detail}</p>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function InteractiveCalendarCard({ block }: { block: CalendarDashboardBlock }) {
  const initialDate = useMemo(() => {
    const seed = block.initialMonth ? `${block.initialMonth}-01` : block.selectedDate || new Date().toISOString().slice(0, 10);
    const parsed = new Date(`${seed}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }, [block.initialMonth, block.selectedDate]);

  const [viewYear, setViewYear] = useState(initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialDate.getMonth());
  const [selectedIso, setSelectedIso] = useState(
    block.selectedDate || block.events?.[0]?.date || new Date().toISOString().slice(0, 10)
  );

  const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(
    new Date(viewYear, viewMonth, 1)
  );
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const eventsByDate = useMemo(() => {
    const map = new Map<string, NonNullable<CalendarDashboardBlock['events']>>();
    for (const ev of block.events || []) {
      const list = map.get(ev.date) || [];
      list.push(ev);
      map.set(ev.date, list);
    }
    return map;
  }, [block.events]);

  const selectedEvents = eventsByDate.get(selectedIso) || [];
  const todayIso = new Date().toISOString().slice(0, 10);

  const moveMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarIcon className="h-4 w-4 text-[#1F6FFF]" />
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">
            {block.title || 'Schedule & Calendar'}
          </h4>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => moveMonth(-1)}
            aria-label="Previous month"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[120px] text-center text-xs font-semibold text-[var(--zapp-text-primary)]">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => moveMonth(1)}
            aria-label="Next month"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[var(--zapp-text-muted)]">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
          <div key={d} className="py-1">
            {d}
          </div>
        ))}
        {Array.from({ length: firstWeekday }).map((_, i) => (
          <div key={`pad-${i}`} />
        ))}
        {Array.from({ length: daysInMonth }).map((_, idx) => {
          const dayNum = idx + 1;
          const iso = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
          const dayEvents = eventsByDate.get(iso) || [];
          const isSelected = selectedIso === iso;
          const isToday = todayIso === iso;
          return (
            <button
              key={iso}
              type="button"
              onClick={() => setSelectedIso(iso)}
              className={`relative flex h-9 flex-col items-center justify-center rounded-lg text-xs font-mono tabular-nums transition-colors ${
                isSelected
                  ? 'bg-[#1F6FFF] text-white font-semibold'
                  : isToday
                  ? 'border border-[#1F6FFF]/60 text-[#1F6FFF] font-semibold'
                  : 'text-[var(--zapp-text-primary)] hover:bg-[var(--zapp-bg-elevated)]'
              }`}
            >
              <span>{dayNum}</span>
              {dayEvents.length > 0 && (
                <span
                  className={`mt-0.5 h-1 w-1 rounded-full ${isSelected ? 'bg-white' : 'bg-[#1F6FFF]'}`}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/50 p-3 space-y-1.5">
        <div className="text-xs font-semibold font-mono text-[var(--zapp-text-primary)]">{selectedIso}</div>
        {selectedEvents.length > 0 ? (
          selectedEvents.map((ev, idx) => (
            <div key={idx} className="text-xs text-[var(--zapp-text-secondary)]">
              <span className="font-medium text-[var(--zapp-text-primary)]">{ev.title}</span>
              {ev.type ? <span className="text-[var(--zapp-text-muted)]"> · {ev.type}</span> : null}
              {ev.note ? <p className="text-[11px] text-[var(--zapp-text-muted)]">{ev.note}</p> : null}
            </div>
          ))
        ) : (
          <p className="text-xs text-[var(--zapp-text-muted)]">No scheduled events on this date.</p>
        )}
      </div>

      {block.comparisons && block.comparisons.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {block.comparisons.map((cmp, idx) => (
            <div
              key={idx}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/40 px-3 py-2 text-xs"
            >
              <span className="text-[var(--zapp-text-secondary)]">{cmp.label}</span>
              <span className="font-mono font-medium tabular-nums text-[var(--zapp-text-primary)]">{cmp.value}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function LocationIntelCard({ block }: { block: LocationCardBlock }) {
  const [copied, setCopied] = useState(false);
  const mapUrl = useMemo(() => {
    if (block.externalMapUrl && /^https?:\/\//i.test(block.externalMapUrl)) {
      return block.externalMapUrl;
    }
    if (block.coordinates) {
      const { lat, lng } = block.coordinates;
      return `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lng)}#map=12/${encodeURIComponent(lat)}/${encodeURIComponent(lng)}`;
    }
    return `https://www.openstreetmap.org/search?query=${encodeURIComponent(block.name)}`;
  }, [block]);

  const coordStr = block.coordinates
    ? `${block.coordinates.lat.toFixed(4)}, ${block.coordinates.lng.toFixed(4)}`
    : null;

  const handleCopyCoords = async () => {
    if (!coordStr) return;
    try {
      await navigator.clipboard.writeText(coordStr);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]">
            <MapPin className="h-5 w-5 text-[#1F6FFF]" />
          </div>
          <div>
            <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{block.name}</h4>
            {(block.region || block.address) && (
              <p className="text-xs text-[var(--zapp-text-secondary)]">{block.address || block.region}</p>
            )}
            {coordStr && (
              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--zapp-text-muted)]">{coordStr}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {coordStr && (
            <button
              type="button"
              onClick={() => void handleCopyCoords()}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-xs text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Coords'}</span>
            </button>
          )}
          <a
            href={mapUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[#1F6FFF] px-3 py-1 text-xs font-medium text-white hover:bg-[#145ce0] transition-colors"
          >
            <span>Open Map</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {block.highlights && block.highlights.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {block.highlights.map((h, idx) => (
            <div
              key={idx}
              className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/50 px-3 py-2 text-xs"
            >
              <span className="text-[11px] text-[var(--zapp-text-muted)]">{h.label}</span>
              <p className="mt-0.5 font-medium text-[var(--zapp-text-primary)]">{h.value}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function MathFormulaCard({ block }: { block: MathFormulaBlock }) {
  const [copied, setCopied] = useState(false);
  const [showSteps, setShowSteps] = useState(true);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(block.expression);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sigma className="h-4 w-4 text-[#1F6FFF]" />
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">
            {block.title || 'Mathematical Expression'}
          </h4>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-xs text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy Formula'}</span>
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] px-4 py-3 font-mono text-sm text-[var(--zapp-text-primary)]">
        {block.expression}
      </div>

      {block.variables && block.variables.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {block.variables.map((v, idx) => (
            <div
              key={idx}
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/40 px-3 py-1.5"
            >
              <span>
                <code className="font-mono font-semibold text-[#1F6FFF]">{v.symbol}</code>{' '}
                <span className="text-[var(--zapp-text-secondary)]">— {v.description}</span>
              </span>
              {v.value && <span className="font-mono text-[var(--zapp-text-primary)]">{v.value}</span>}
            </div>
          ))}
        </div>
      )}

      {block.steps && block.steps.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setShowSteps((s) => !s)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1F6FFF] hover:underline"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showSteps ? 'rotate-180' : ''}`} />
            <span>{showSteps ? 'Hide derivation steps' : 'Show derivation steps'}</span>
          </button>
          {showSteps && (
            <ol className="space-y-1.5 pl-4 text-xs text-[var(--zapp-text-secondary)] list-decimal">
              {block.steps.map((st, idx) => (
                <li key={idx}>{st}</li>
              ))}
            </ol>
          )}
        </div>
      )}

      {block.result && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400">
          Result: {block.result}
        </div>
      )}
    </section>
  );
}

function AccordionSectionsCard({ block }: { block: AccordionSectionBlock }) {
  const [openMap, setOpenMap] = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {};
    block.sections.forEach((s, idx) => {
      init[idx] = Boolean(s.defaultOpen);
    });
    return init;
  });

  if (!block.sections || block.sections.length === 0) return null;
  const allOpen = block.sections.every((_, idx) => Boolean(openMap[idx]));

  const toggleAll = () => {
    const nextState = !allOpen;
    const nextMap: Record<number, boolean> = {};
    block.sections.forEach((_, idx) => {
      nextMap[idx] = nextState;
    });
    setOpenMap(nextMap);
  };

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        {block.title && (
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{block.title}</h4>
        )}
        <button
          type="button"
          onClick={toggleAll}
          className="ml-auto text-xs font-medium text-[#1F6FFF] hover:underline"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="divide-y divide-[var(--zapp-border)] rounded-xl border border-[var(--zapp-border)] overflow-hidden">
        {block.sections.map((sec, idx) => {
          const isOpen = Boolean(openMap[idx]);
          return (
            <div key={idx} className="bg-[var(--zapp-bg-elevated)]/30">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpenMap((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                className="flex w-full min-h-[44px] items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[var(--zapp-bg-elevated)]/70 transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-semibold text-[var(--zapp-text-primary)]">{sec.heading}</p>
                  {sec.summary && !isOpen && (
                    <p className="text-[11px] text-[var(--zapp-text-muted)] truncate">{sec.summary}</p>
                  )}
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[var(--zapp-text-muted)] transition-transform ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {isOpen && (
                <div className="border-t border-[var(--zapp-border)] px-3.5 py-3 text-xs sm:text-[13px] leading-relaxed text-[var(--zapp-text-secondary)] whitespace-pre-wrap">
                  {sec.body}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function MediaGalleryCard({ block }: { block: MediaGalleryBlock }) {
  const [failedImages, setFailedImages] = useState<Record<number, boolean>>({});
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxIdx(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIdx]);

  if (!block.items || block.items.length === 0) return null;
  const activeItem = lightboxIdx !== null ? block.items[lightboxIdx] : null;

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3">
      {block.title && (
        <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">{block.title}</h4>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {block.items.map((item, idx) => {
          const canRenderImg = Boolean(item.imageUrl && !failedImages[idx]);
          return (
            <button
              key={idx}
              type="button"
              onClick={() => setLightboxIdx(idx)}
              className="group overflow-hidden rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)] text-left hover:border-[#1F6FFF]/60 transition-colors"
            >
              <div className="aspect-video w-full overflow-hidden bg-zinc-900 flex items-center justify-center">
                {canRenderImg ? (
                  <img
                    src={item.imageUrl}
                    alt={item.title}
                    onError={() => setFailedImages((prev) => ({ ...prev, [idx]: true }))}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-1.5 px-3 text-center text-zinc-400">
                    <ImageIcon className="h-6 w-6 text-[#1F6FFF]" />
                    <span className="text-xs font-medium text-zinc-200 line-clamp-2">
                      {item.fallbackLabel || item.title}
                    </span>
                  </div>
                )}
              </div>
              <div className="p-2.5">
                <p className="text-xs font-semibold text-[var(--zapp-text-primary)] truncate">{item.title}</p>
                {item.caption && (
                  <p className="mt-0.5 text-[11px] text-[var(--zapp-text-muted)] line-clamp-2">{item.caption}</p>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {activeItem && lightboxIdx !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxIdx(null)}
        >
          <div
            className="max-w-2xl w-full rounded-2xl border border-[#23232C] bg-[#101014] p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-white">{activeItem.title}</p>
              <button
                type="button"
                onClick={() => setLightboxIdx(null)}
                aria-label="Close lightbox"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-hidden rounded-xl bg-black flex items-center justify-center min-h-[220px]">
              {activeItem.imageUrl && !failedImages[lightboxIdx] ? (
                <img
                  src={activeItem.imageUrl}
                  alt={activeItem.title}
                  className="max-h-[70vh] w-auto object-contain"
                />
              ) : (
                <div className="p-8 text-center text-zinc-300 text-sm">
                  {activeItem.fallbackLabel || activeItem.title}
                </div>
              )}
            </div>
            {activeItem.caption && <p className="text-xs text-zinc-400">{activeItem.caption}</p>}
          </div>
        </div>
      )}
    </section>
  );
}

function FlashcardsCard({ block }: { block: FlashcardsBlock }) {
  const cards = block.cards || [];
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [mastered, setMastered] = useState<Record<number, boolean>>({});

  if (cards.length === 0) return null;
  const current = cards[index] || cards[0];
  const masteredCount = Object.values(mastered).filter(Boolean).length;

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#1F6FFF]" />
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">
            {block.title || 'Study Flashcards'}
          </h4>
        </div>
        <span className="font-mono text-xs tabular-nums text-[var(--zapp-text-muted)]">
          {index + 1} / {cards.length} · Mastered {masteredCount}
        </span>
      </div>

      <button
        type="button"
        onClick={() => setFlipped((f) => !f)}
        className={`w-full min-h-[120px] rounded-xl border p-4 text-left transition-colors ${
          flipped
            ? 'border-[#1F6FFF]/50 bg-[#1F6FFF]/10'
            : 'border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/60 hover:border-[#1F6FFF]/40'
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-[var(--zapp-text-muted)] mb-2">
          <span>{flipped ? 'Answer' : 'Prompt — click to flip'}</span>
          <RotateCw className="h-3.5 w-3.5" />
        </div>
        <p className="text-sm font-medium text-[var(--zapp-text-primary)] leading-relaxed">
          {flipped ? current.back : current.front}
        </p>
        {!flipped && current.hint && (
          <p className="mt-2 text-xs text-[var(--zapp-text-muted)]">Hint: {current.hint}</p>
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
            aria-label="Previous card"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setFlipped(false);
              setIndex((i) => (i + 1) % cards.length);
            }}
            aria-label="Next card"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <button
          type="button"
          onClick={() => setMastered((prev) => ({ ...prev, [index]: !prev[index] }))}
          className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
            mastered[index]
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-500'
              : 'border-[var(--zapp-border)] text-[var(--zapp-text-secondary)] hover:bg-[var(--zapp-bg-elevated)]'
          }`}
        >
          <Check className="h-3.5 w-3.5" />
          <span>{mastered[index] ? 'Mastered' : 'Mark mastered'}</span>
        </button>
      </div>
    </section>
  );
}

function QuizCard({ block }: { block: QuizBlock }) {
  const questions = block.questions || [];
  const [answers, setAnswers] = useState<Record<number, number>>({});
  if (questions.length === 0) return null;

  const answeredCount = Object.keys(answers).length;
  const correctCount = questions.reduce((sum, q, idx) => (answers[idx] === q.correctIndex ? sum + 1 : sum), 0);

  return (
    <section className="rounded-2xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HelpCircle className="h-4 w-4 text-[#1F6FFF]" />
          <h4 className="font-display text-sm font-semibold text-[var(--zapp-text-primary)]">
            {block.title || 'Knowledge Check'}
          </h4>
        </div>
        <span className="font-mono text-xs tabular-nums text-[var(--zapp-text-muted)]">
          Score {correctCount}/{answeredCount || questions.length}
        </span>
      </div>

      {questions.map((q, qIdx) => {
        const chosen = answers[qIdx];
        const hasAnswered = chosen !== undefined;
        return (
          <div
            key={qIdx}
            className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-elevated)]/40 p-3.5 space-y-2.5"
          >
            <p className="text-sm font-medium text-[var(--zapp-text-primary)]">
              {qIdx + 1}. {q.question}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {q.options.map((opt, oIdx) => {
                const isSelected = chosen === oIdx;
                const isRight = oIdx === q.correctIndex;
                let cls =
                  'border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] text-[var(--zapp-text-secondary)] hover:border-[#1F6FFF]/60';
                if (hasAnswered) {
                  if (isRight) {
                    cls = 'border-emerald-500/60 bg-emerald-500/12 text-emerald-500';
                  } else if (isSelected) {
                    cls = 'border-red-500/60 bg-red-500/12 text-red-500';
                  }
                }
                return (
                  <button
                    key={oIdx}
                    type="button"
                    onClick={() => setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }))}
                    className={`min-h-[38px] rounded-lg border px-3 py-2 text-left text-xs transition-colors ${cls}`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
            {hasAnswered && q.explanation && (
              <p className="text-xs text-[var(--zapp-text-secondary)] border-t border-[var(--zapp-border)] pt-2">
                {q.explanation}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function renderResponseUIBlock(
  block: ResponseUIBlock,
  opts: {
    messageId: string;
    blockIndex: number;
    onAddVisualTasks?: (steps: Array<{ title: string; owner?: string; timeframe?: string }>) => Promise<void> | void;
  }
) {
  switch (block.kind) {
    case 'metric_grid':
      return <MetricGridCard block={block} />;
    case 'chart':
      return <InteractiveChartCard block={block} />;
    case 'comparison_table':
      return <ComparisonTableCard block={block} />;
    case 'weather':
      return <WeatherDashboardCard block={block} />;
    case 'finance':
      return <FinanceDashboardCard block={block} />;
    case 'checklist':
      return (
        <InteractiveChecklistCard
          block={block}
          storageKey={`zapp:checklist:${opts.messageId}:${opts.blockIndex}`}
          onAddVisualTasks={opts.onAddVisualTasks}
        />
      );
    case 'timeline':
      return <TimelineCard block={block} />;
    case 'calendar':
      return <InteractiveCalendarCard block={block} />;
    case 'location':
      return <LocationIntelCard block={block} />;
    case 'math':
      return <MathFormulaCard block={block} />;
    case 'accordion':
      return <AccordionSectionsCard block={block} />;
    case 'gallery':
      return <MediaGalleryCard block={block} />;
    case 'flashcards':
      return <FlashcardsCard block={block} />;
    case 'quiz':
      return <QuizCard block={block} />;
    default:
      return null;
  }
}

export interface ResponseUIRendererProps {
  envelope: ResponseUIEnvelope;
  messageId: string;
  isStreaming?: boolean;
  onFollowUpPrompt?: (prompt: string) => void;
  onAddVisualTasks?: (steps: Array<{ title: string; owner?: string; timeframe?: string }>) => Promise<void> | void;
}

export function ResponseUIRenderer({
  envelope,
  messageId,
  isStreaming = false,
  onFollowUpPrompt,
  onAddVisualTasks,
}: ResponseUIRendererProps) {
  if (!envelope || (envelope.blocks.length === 0 && envelope.followUps.length === 0)) {
    return null;
  }

  return (
    <div className="mt-3 space-y-3">
      {envelope.blocks.map((block, idx) => (
        <div key={`${messageId}-${block.kind}-${idx}`}>
          {renderResponseUIBlock(block, { messageId, blockIndex: idx, onAddVisualTasks })}
        </div>
      ))}

      {!isStreaming && envelope.followUps.length > 0 && onFollowUpPrompt && (
        <div className="flex flex-wrap gap-2 pt-1">
          {envelope.followUps.map((item, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onFollowUpPrompt(item.prompt)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--zapp-text-primary)] hover:border-[#1F6FFF]/60 hover:text-[#1F6FFF] transition-colors text-left"
            >
              <span>{item.label}</span>
              <ArrowRight className="h-3 w-3 shrink-0 opacity-70" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
