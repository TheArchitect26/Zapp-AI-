export type ResponseIntentCategory =
  | 'greeting'
  | 'general_knowledge'
  | 'weather'
  | 'finance'
  | 'research'
  | 'coding'
  | 'planning'
  | 'business'
  | 'calendar'
  | 'comparison'
  | 'math'
  | 'location';

export type ResponseLayoutMode =
  | 'conversational'
  | 'structured'
  | 'analytical_dashboard'
  | 'comparison'
  | 'action_plan'
  | 'code_workspace'
  | 'weather_board'
  | 'calendar_board'
  | 'research_report';

export interface MetricGridBlock {
  kind: 'metric_grid';
  title?: string;
  items: Array<{
    label: string;
    value: string;
    delta?: string;
    tone?: 'neutral' | 'positive' | 'warning' | 'negative';
  }>;
}

export interface ChartBlock {
  kind: 'chart';
  chartType: 'bar' | 'line' | 'donut';
  title?: string;
  subtitle?: string;
  unit?: string;
  series: Array<{
    label: string;
    value: number;
    color?: string;
  }>;
}

export interface ComparisonTableBlock {
  kind: 'comparison_table';
  title?: string;
  columns?: string[];
  rows?: string[][];
  options?: Array<{
    name: string;
    badge?: string;
    verdict?: string;
    pros?: string[];
    cons?: string[];
  }>;
}

export type WeatherIconKind =
  | 'sun'
  | 'partly_cloudy'
  | 'cloudy'
  | 'rain'
  | 'storm'
  | 'wind'
  | 'fog'
  | 'snow';

export interface WeatherDashboardBlock {
  kind: 'weather';
  location: string;
  condition: string;
  icon?: WeatherIconKind;
  temperatureC?: number | string;
  feelsLikeC?: number | string;
  humidityPct?: number | string;
  windKph?: number | string;
  uvIndex?: string;
  precipitationChancePct?: number | string;
  observationNote?: string;
  forecast?: Array<{
    day: string;
    condition: string;
    icon?: WeatherIconKind;
    highC: number | string;
    lowC: number | string;
    precipPct?: number | string;
  }>;
}

export interface FinanceDashboardBlock {
  kind: 'finance';
  title?: string;
  currency?: string;
  summaryMetrics: Array<{
    label: string;
    value: string;
    delta?: string;
    tone?: 'neutral' | 'positive' | 'warning' | 'negative';
  }>;
  lineItems?: Array<{
    label: string;
    category?: string;
    amount: string;
    numericAmount?: number;
    kind?: 'income' | 'expense' | 'balance' | 'projection';
  }>;
  chartSeries?: Array<{
    label: string;
    value: number;
  }>;
}

export interface ChecklistBlock {
  kind: 'checklist';
  title?: string;
  steps: Array<{
    id: string;
    step?: number | string;
    title: string;
    detail?: string;
    owner?: string;
    timeframe?: string;
    status?: 'done' | 'next' | 'pending';
    completed?: boolean;
  }>;
}

export interface TimelineBlock {
  kind: 'timeline';
  title?: string;
  items: Array<{
    phase: string;
    title: string;
    detail?: string;
    status?: 'done' | 'active' | 'upcoming';
  }>;
}

export interface CalendarDashboardBlock {
  kind: 'calendar';
  title?: string;
  initialMonth?: string; // YYYY-MM
  selectedDate?: string; // YYYY-MM-DD
  events?: Array<{
    date: string; // YYYY-MM-DD
    title: string;
    type?: 'deadline' | 'event' | 'reminder' | 'milestone';
    note?: string;
  }>;
  comparisons?: Array<{
    label: string;
    value: string;
  }>;
}

export interface LocationCardBlock {
  kind: 'location';
  name: string;
  address?: string;
  region?: string;
  coordinates?: {
    lat: number;
    lng: number;
  };
  highlights?: Array<{
    label: string;
    value: string;
  }>;
  externalMapUrl?: string;
}

export interface MathFormulaBlock {
  kind: 'math';
  title?: string;
  expression: string;
  variables?: Array<{
    symbol: string;
    description: string;
    value?: string;
  }>;
  steps?: string[];
  result?: string;
}

export interface AccordionSectionBlock {
  kind: 'accordion';
  title?: string;
  sections: Array<{
    heading: string;
    summary?: string;
    body: string;
    defaultOpen?: boolean;
  }>;
}

export interface MediaGalleryBlock {
  kind: 'gallery';
  title?: string;
  items: Array<{
    title: string;
    caption?: string;
    imageUrl?: string;
    fallbackLabel?: string;
  }>;
}

export interface FlashcardsBlock {
  kind: 'flashcards';
  title?: string;
  cards: Array<{
    front: string;
    back: string;
    hint?: string;
  }>;
}

export interface QuizBlock {
  kind: 'quiz';
  title?: string;
  questions: Array<{
    question: string;
    options: string[];
    correctIndex: number;
    explanation?: string;
  }>;
}

export type ResponseUIBlock =
  | MetricGridBlock
  | ChartBlock
  | ComparisonTableBlock
  | WeatherDashboardBlock
  | FinanceDashboardBlock
  | ChecklistBlock
  | TimelineBlock
  | CalendarDashboardBlock
  | LocationCardBlock
  | MathFormulaBlock
  | AccordionSectionBlock
  | MediaGalleryBlock
  | FlashcardsBlock
  | QuizBlock;

export interface ResponseUIEnvelope {
  version: 1;
  category: ResponseIntentCategory;
  layoutMode: ResponseLayoutMode;
  renderMarkdown: boolean;
  cleanMarkdown: string;
  blocks: ResponseUIBlock[];
  followUps: Array<{ label: string; prompt: string }>;
}

export interface ResponseIntentPlan {
  category: ResponseIntentCategory;
  layoutMode: ResponseLayoutMode;
  suppressVisuals: boolean;
  preferredBlockKinds: Array<ResponseUIBlock['kind']>;
}

const GREETING_RE =
  /^(?:hi|hello|hey|howzit|good\s+(?:morning|afternoon|evening)|sawubona|molo|dumela|goeie\s+(?:m[oô]re|middag|naand)|thanks|thank\s+you|cheers|ok(?:ay)?|cool|awesome|yo|sup)(?:[\s,!?.]+(?:zapp|zapp ai|there|friend|bro|mate|boss))?[\s!?.]*$/i;

const WEATHER_RE = /\b(weather|forecast|temperature|rain(?:ing|fall)?|humidity|uv index|wind speed|celsius|fahrenheit|sunny|cloudy|storm|climate today)\b/i;
const CALENDAR_RE = /\b(calendar|schedule|dates?|month(?:ly)?\s+plan|day of the week|days between|how many days|deadline dates?|week\s+\d+|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;
const FINANCE_RE = /\b(budget|cash\s?flow|income|expenses?|profit|margin|roi|break[- ]?even|loan|repayment|interest rate|mortgage|bond|salary|payroll|vat|tax|revenue|balance sheet|financial\s+(?:summary|plan|projection|model)|zar|rand|usd|\br\s?\d[\d,.]*)\b/i;
const BUSINESS_RE = /\b(kpi|metrics?|okr|quarterly|q[1-4]\b|revenue growth|churn|cac|ltv|funnel|business\s+(?:plan|strategy|dashboard|case|projection|proposal)|executive summary|swot|market size|go[- ]to[- ]market)\b/i;
const CODING_RE = /```[\s\S]*```|\b(code|debug|refactor|function|typescript|javascript|python|sql|react|express|endpoint|api|regex|bug|stack trace|algorithm|docker|css|html|component|unit test|database schema)\b/i;
const STRONG_CODING_RE = /```[\s\S]*```|\b(write|implement|refactor|debug|optimize|fix)\b.*\b(function|script|code|endpoint|typescript|javascript|python|sql|react|component|unit test|regex|query)\b|\b(typescript|javascript|python|stack trace|unit test|refactor|regex|sql query)\b/i;
const PLANNING_RE = /\b(roadmap|checklist|step[- ]by[- ]step|action plan|how to\b|timeline|milestones?|project plan|sprint plan|launch plan|onboarding steps|to-?do list|playbook|workflow)\b/i;
const COMPARISON_RE = /\b(compare|comparison|vs\.?|versus|pros\s+and\s+cons|differences?\s+between|which\s+(?:one|is)\s+better|trade[- ]?offs?|alternatives?\s+to)\b/i;
const MATH_RE = /\b(equation|formula|solve\s+for|derivative|integral|quadratic|matrix|eigen|probability|variance|standard deviation|calculate|algebra|calculus|trigonometry|theorem|proof)\b|[=+\-*/^]\s*\d+\s*[a-zA-Z]|\$\$[\s\S]+\$\$/i;
const LOCATION_RE = /\b(where\s+is|coordinates|latitude|longitude|directions\s+to|map\s+of|address\s+of|distance\s+between|time\s+zone\s+of|located\s+in)\b/i;
const RESEARCH_RE = /\b(research|literature|study findings|citations?|sources?|evidence|policy\s+analysis|report\s+on|deep\s+dive|benchmark|statistics|market\s+analysis|evaluate)\b/i;

export function classifyResponseIntent(
  userMessage: string,
  options?: { hasWebSearch?: boolean; isCodingTool?: boolean }
): ResponseIntentPlan {
  const text = (userMessage || '').trim();
  const wordCount = text.split(/\s+/).filter(Boolean).length;

  if (!text || (wordCount <= 5 && GREETING_RE.test(text))) {
    return {
      category: 'greeting',
      layoutMode: 'conversational',
      suppressVisuals: true,
      preferredBlockKinds: [],
    };
  }

  if (WEATHER_RE.test(text)) {
    return {
      category: 'weather',
      layoutMode: 'weather_board',
      suppressVisuals: false,
      preferredBlockKinds: ['weather', 'chart'],
    };
  }

  if (CALENDAR_RE.test(text) && !FINANCE_RE.test(text)) {
    return {
      category: 'calendar',
      layoutMode: 'calendar_board',
      suppressVisuals: false,
      preferredBlockKinds: ['calendar', 'timeline'],
    };
  }

  if (options?.isCodingTool || STRONG_CODING_RE.test(text)) {
    return {
      category: 'coding',
      layoutMode: 'code_workspace',
      suppressVisuals: false,
      preferredBlockKinds: ['accordion', 'comparison_table'],
    };
  }

  if (FINANCE_RE.test(text)) {
    return {
      category: 'finance',
      layoutMode: 'analytical_dashboard',
      suppressVisuals: false,
      preferredBlockKinds: ['finance', 'metric_grid', 'chart', 'comparison_table'],
    };
  }

  if (PLANNING_RE.test(text) && !COMPARISON_RE.test(text)) {
    return {
      category: 'planning',
      layoutMode: 'action_plan',
      suppressVisuals: false,
      preferredBlockKinds: ['checklist', 'timeline'],
    };
  }

  if (CODING_RE.test(text)) {
    return {
      category: 'coding',
      layoutMode: 'code_workspace',
      suppressVisuals: false,
      preferredBlockKinds: ['accordion', 'comparison_table'],
    };
  }

  if (COMPARISON_RE.test(text)) {
    return {
      category: 'comparison',
      layoutMode: 'comparison',
      suppressVisuals: false,
      preferredBlockKinds: ['comparison_table', 'metric_grid'],
    };
  }

  if (BUSINESS_RE.test(text)) {
    return {
      category: 'business',
      layoutMode: 'analytical_dashboard',
      suppressVisuals: false,
      preferredBlockKinds: ['metric_grid', 'chart', 'comparison_table', 'checklist'],
    };
  }

  if (PLANNING_RE.test(text)) {
    return {
      category: 'planning',
      layoutMode: 'action_plan',
      suppressVisuals: false,
      preferredBlockKinds: ['checklist', 'timeline'],
    };
  }

  if (MATH_RE.test(text)) {
    return {
      category: 'math',
      layoutMode: 'structured',
      suppressVisuals: false,
      preferredBlockKinds: ['math', 'chart'],
    };
  }

  if (LOCATION_RE.test(text)) {
    return {
      category: 'location',
      layoutMode: 'structured',
      suppressVisuals: false,
      preferredBlockKinds: ['location', 'comparison_table'],
    };
  }

  if (options?.hasWebSearch || RESEARCH_RE.test(text)) {
    return {
      category: 'research',
      layoutMode: 'research_report',
      suppressVisuals: false,
      preferredBlockKinds: ['metric_grid', 'comparison_table', 'accordion'],
    };
  }

  if (wordCount <= 8 && !text.includes('\n')) {
    return {
      category: 'general_knowledge',
      layoutMode: 'conversational',
      suppressVisuals: true,
      preferredBlockKinds: [],
    };
  }

  return {
    category: 'general_knowledge',
    layoutMode: 'structured',
    suppressVisuals: false,
    preferredBlockKinds: ['metric_grid', 'accordion', 'comparison_table'],
  };
}

export function buildResponseUIHintPrompt(plan: ResponseIntentPlan): string {
  if (plan.suppressVisuals || plan.category === 'greeting') {
    return [
      '--- RESPONSE FORMAT DISCIPLINE ---',
      '- Reply naturally and conversationally. Do NOT emit `zapp-ui`, `zapp-visual`, or `zapp-actions` JSON blocks or forced dashboards for short casual messages.',
    ].join('\n');
  }

  const examplesByCategory: Record<ResponseIntentCategory, string> = {
    greeting: '',
    general_knowledge:
      'Use crisp Markdown headings and clear sections. If helpful, embed ONE `zapp-ui` block (`metric_grid`, `accordion`, `comparison_table`, `flashcards`, or `quiz`).',
    weather:
      'When giving weather/forecast information (from verified live search or clearly noted historical climate guidance — NEVER fabricate live readings if unavailable), include a `zapp-ui` JSON block: {"kind":"weather","location":"City","condition":"Partly cloudy","icon":"partly_cloudy","temperatureC":22,"feelsLikeC":21,"humidityPct":48,"windKph":16,"observationNote":"Verified search / seasonal average","forecast":[{"day":"Mon","condition":"Sunny","icon":"sun","highC":24,"lowC":12,"precipPct":10}]}.',
    finance:
      'For financial figures, budgets, cashflow, or ZAR calculations, include a `zapp-ui` block: {"kind":"finance","title":"Financial Summary","currency":"ZAR","summaryMetrics":[{"label":"Total Income","value":"R45,000","tone":"positive"}],"lineItems":[{"label":"Operating Costs","category":"Fixed","amount":"R12,000","numericAmount":12000,"kind":"expense"}],"chartSeries":[{"label":"Rent","value":8000},{"label":"Software","value":4000}]}.',
    business:
      'For business dashboards/projections, blend crisp executive summary prose with `metric_grid`, `chart` (`bar` | `line` | `donut`), and `comparison_table` blocks.',
    research:
      'Use Executive Summary + Findings headings, Markdown comparison tables or `comparison_table` blocks, and cite ONLY verified URLs provided in context.',
    coding:
      'Lead with clear explanation and syntax-highlighted Markdown code blocks with exact language identifiers (`ts`, `python`, `sql`, `bash`, etc.). Only add a `zapp-ui` block (`accordion` or `comparison_table`) when comparing architectures or summarizing edge cases.',
    planning:
      'Present actionable steps with a `zapp-ui` `checklist` or `timeline` block: {"kind":"checklist","title":"Action Plan","steps":[{"id":"1","title":"Step title","detail":"Concrete action","timeframe":"Day 1","owner":"Owner","completed":false}]}.',
    calendar:
      'For date schedules, month views, or deadline comparisons, include a `zapp-ui` `calendar` block: {"kind":"calendar","title":"Schedule","initialMonth":"2027-01","selectedDate":"2027-01-15","events":[{"date":"2027-01-15","title":"Milestone","type":"deadline","note":"Details"}],"comparisons":[{"label":"Duration","value":"14 days"}]}.',
    comparison:
      'Include a structured `zapp-ui` `comparison_table` block with columns/rows and/or options (name, badge, verdict, pros, cons) alongside concise prose recommendations.',
    math:
      'Show clear step-by-step derivations and include a `zapp-ui` `math` block: {"kind":"math","title":"Formula","expression":"E = mc^2","variables":[{"symbol":"m","description":"Mass","value":"kg"}],"steps":["Step 1"],"result":"Final answer"}.',
    location:
      'Include a `zapp-ui` `location` block when geographic details are central: {"kind":"location","name":"Place","region":"Province / Country","coordinates":{"lat":-26.2041,"lng":28.0473},"highlights":[{"label":"Time Zone","value":"SAST (UTC+2)"}]}.',
  };

  return [
    '--- CENTRAL RESPONSE UI ARCHITECTURE ---',
    `Detected request profile: ${plan.category} (${plan.layoutMode}).`,
    examplesByCategory[plan.category] || examplesByCategory.general_knowledge,
    'Strict Schema Rules:',
    '- Output at most 2 concise ` ```zapp-ui ` (or ` ```zapp-visual `) JSON blocks per turn, ONLY with verified/derived numbers (never invent fake figures).',
    '- JSON inside fenced blocks MUST be strictly valid single-object JSON (double quotes, no trailing commas, no comments).',
    '- Optionally end substantive responses with ONE ` ```zapp-actions ` JSON array of 2–3 short follow-up prompts.',
    '- Never talk about or apologize for the JSON fences in your prose.',
  ].join('\n');
}

function legacyVisualToResponseBlock(raw: Record<string, unknown>): ResponseUIBlock | null {
  const kind = String(raw.kind || '').trim();
  if (!kind) return null;

  if (kind === 'metrics' || kind === 'metric_grid') {
    const items = Array.isArray(raw.items) ? raw.items : [];
    const normalized = items
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .slice(0, 8)
      .map((it) => ({
        label: String(it.label || '').trim(),
        value: String(it.value ?? '').trim(),
        delta: typeof it.delta === 'string' ? it.delta : undefined,
        tone: (['neutral', 'positive', 'warning', 'negative'].includes(String(it.tone))
          ? String(it.tone)
          : 'neutral') as 'neutral' | 'positive' | 'warning' | 'negative',
      }))
      .filter((it) => it.label && it.value);
    if (normalized.length === 0) return null;
    return {
      kind: 'metric_grid',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      items: normalized,
    };
  }

  if (kind === 'chart') {
    const seriesRaw = Array.isArray(raw.series) ? raw.series : [];
    const series = seriesRaw
      .filter((pt): pt is Record<string, unknown> => Boolean(pt && typeof pt === 'object'))
      .slice(0, 14)
      .map((pt) => ({
        label: String(pt.label || '').trim(),
        value: Number(pt.value),
        color: typeof pt.color === 'string' ? pt.color : undefined,
      }))
      .filter((pt) => pt.label && Number.isFinite(pt.value));
    if (series.length === 0) return null;
    const rawType = String(raw.chartType || 'bar');
    const chartType = rawType === 'line' || rawType === 'donut' ? rawType : 'bar';
    return {
      kind: 'chart',
      chartType,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : undefined,
      unit: typeof raw.unit === 'string' ? raw.unit : undefined,
      series,
    };
  }

  if (kind === 'comparison' || kind === 'comparison_table') {
    const columns = Array.isArray(raw.columns) ? raw.columns.map((c) => String(c)) : undefined;
    const rows = Array.isArray(raw.rows)
      ? raw.rows.filter(Array.isArray).map((r) => r.map((cell) => String(cell ?? '')))
      : undefined;
    const options = Array.isArray(raw.options)
      ? raw.options
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
          .slice(0, 6)
          .map((o) => ({
            name: String(o.name || '').trim(),
            badge: typeof o.badge === 'string' ? o.badge : undefined,
            verdict: typeof o.verdict === 'string' ? o.verdict : undefined,
            pros: Array.isArray(o.pros) ? o.pros.map(String).filter(Boolean) : undefined,
            cons: Array.isArray(o.cons) ? o.cons.map(String).filter(Boolean) : undefined,
          }))
          .filter((o) => o.name)
      : undefined;
    if ((!columns || columns.length === 0) && (!options || options.length === 0)) return null;
    return {
      kind: 'comparison_table',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      columns,
      rows,
      options,
    };
  }

  if (kind === 'steps' || kind === 'checklist') {
    const stepsRaw = Array.isArray(raw.steps) ? raw.steps : [];
    const steps = stepsRaw
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .slice(0, 16)
      .map((s, idx) => ({
        id: String(s.id || s.step || `step-${idx + 1}`),
        step: typeof s.step === 'number' || typeof s.step === 'string' ? s.step : idx + 1,
        title: String(s.title || '').trim(),
        detail: typeof s.detail === 'string' ? s.detail : undefined,
        owner: typeof s.owner === 'string' ? s.owner : undefined,
        timeframe: typeof s.timeframe === 'string' ? s.timeframe : undefined,
        status: (['done', 'next', 'pending'].includes(String(s.status))
          ? String(s.status)
          : s.completed
          ? 'done'
          : 'pending') as 'done' | 'next' | 'pending',
        completed: Boolean(s.completed || s.status === 'done'),
      }))
      .filter((s) => s.title);
    if (steps.length === 0) return null;
    return {
      kind: 'checklist',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      steps,
    };
  }

  if (kind === 'timeline') {
    const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
    const items = itemsRaw
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .slice(0, 14)
      .map((it, idx) => ({
        phase: String(it.phase || it.dateOrPhase || `Phase ${idx + 1}`).trim(),
        title: String(it.title || '').trim(),
        detail: typeof it.detail === 'string' ? it.detail : undefined,
        status: (['done', 'active', 'upcoming'].includes(String(it.status))
          ? String(it.status)
          : 'upcoming') as 'done' | 'active' | 'upcoming',
      }))
      .filter((it) => it.title);
    if (items.length === 0) return null;
    return { kind: 'timeline', title: typeof raw.title === 'string' ? raw.title : undefined, items };
  }

  if (kind === 'weather') {
    const location = String(raw.location || '').trim();
    const condition = String(raw.condition || '').trim();
    if (!location && !condition) return null;
    const allowedIcons = new Set(['sun', 'partly_cloudy', 'cloudy', 'rain', 'storm', 'wind', 'fog', 'snow']);
    const icon = allowedIcons.has(String(raw.icon)) ? (String(raw.icon) as WeatherIconKind) : undefined;
    const forecast = Array.isArray(raw.forecast)
      ? raw.forecast
          .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
          .slice(0, 10)
          .map((f) => ({
            day: String(f.day || '').trim(),
            condition: String(f.condition || '').trim(),
            icon: allowedIcons.has(String(f.icon)) ? (String(f.icon) as WeatherIconKind) : undefined,
            highC: (typeof f.highC === 'number' || typeof f.highC === 'string') ? f.highC : '-',
            lowC: (typeof f.lowC === 'number' || typeof f.lowC === 'string') ? f.lowC : '-',
            precipPct: (typeof f.precipPct === 'number' || typeof f.precipPct === 'string') ? f.precipPct : undefined,
          }))
          .filter((f) => f.day)
      : undefined;
    return {
      kind: 'weather',
      location: location || 'Weather Overview',
      condition: condition || 'Summary',
      icon,
      temperatureC:
        typeof raw.temperatureC === 'number' || typeof raw.temperatureC === 'string'
          ? raw.temperatureC
          : undefined,
      feelsLikeC:
        typeof raw.feelsLikeC === 'number' || typeof raw.feelsLikeC === 'string'
          ? raw.feelsLikeC
          : undefined,
      humidityPct:
        typeof raw.humidityPct === 'number' || typeof raw.humidityPct === 'string'
          ? raw.humidityPct
          : undefined,
      windKph:
        typeof raw.windKph === 'number' || typeof raw.windKph === 'string' ? raw.windKph : undefined,
      uvIndex: typeof raw.uvIndex === 'string' ? raw.uvIndex : undefined,
      precipitationChancePct:
        typeof raw.precipitationChancePct === 'number' || typeof raw.precipitationChancePct === 'string'
          ? raw.precipitationChancePct
          : undefined,
      observationNote: typeof raw.observationNote === 'string' ? raw.observationNote : undefined,
      forecast,
    };
  }

  if (kind === 'finance') {
    const summaryMetricsRaw = Array.isArray(raw.summaryMetrics) ? raw.summaryMetrics : [];
    const summaryMetrics = summaryMetricsRaw
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .slice(0, 6)
      .map((m) => ({
        label: String(m.label || '').trim(),
        value: String(m.value ?? '').trim(),
        delta: typeof m.delta === 'string' ? m.delta : undefined,
        tone: (['neutral', 'positive', 'warning', 'negative'].includes(String(m.tone))
          ? String(m.tone)
          : 'neutral') as 'neutral' | 'positive' | 'warning' | 'negative',
      }))
      .filter((m) => m.label && m.value);

    const lineItems = Array.isArray(raw.lineItems)
      ? raw.lineItems
          .filter((li): li is Record<string, unknown> => Boolean(li && typeof li === 'object'))
          .slice(0, 20)
          .map((li) => ({
            label: String(li.label || '').trim(),
            category: typeof li.category === 'string' ? li.category : undefined,
            amount: String(li.amount ?? '').trim(),
            numericAmount: Number.isFinite(Number(li.numericAmount)) ? Number(li.numericAmount) : undefined,
            kind: (['income', 'expense', 'balance', 'projection'].includes(String(li.kind))
              ? String(li.kind)
              : 'expense') as 'income' | 'expense' | 'balance' | 'projection',
          }))
          .filter((li) => li.label && li.amount)
      : undefined;

    const chartSeries = Array.isArray(raw.chartSeries)
      ? raw.chartSeries
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .slice(0, 12)
          .map((c) => ({ label: String(c.label || '').trim(), value: Number(c.value) }))
          .filter((c) => c.label && Number.isFinite(c.value))
      : undefined;

    if (summaryMetrics.length === 0 && (!lineItems || lineItems.length === 0)) return null;
    return {
      kind: 'finance',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      currency: typeof raw.currency === 'string' ? raw.currency : 'ZAR',
      summaryMetrics,
      lineItems,
      chartSeries,
    };
  }

  if (kind === 'calendar') {
    const events = Array.isArray(raw.events)
      ? raw.events
          .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
          .slice(0, 30)
          .map((e) => ({
            date: String(e.date || '').trim(),
            title: String(e.title || '').trim(),
            type: (['deadline', 'event', 'reminder', 'milestone'].includes(String(e.type))
              ? String(e.type)
              : 'event') as 'deadline' | 'event' | 'reminder' | 'milestone',
            note: typeof e.note === 'string' ? e.note : undefined,
          }))
          .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.title)
      : undefined;
    const comparisons = Array.isArray(raw.comparisons)
      ? raw.comparisons
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .slice(0, 6)
          .map((c) => ({ label: String(c.label || '').trim(), value: String(c.value || '').trim() }))
          .filter((c) => c.label && c.value)
      : undefined;

    return {
      kind: 'calendar',
      title: typeof raw.title === 'string' ? raw.title : 'Interactive Calendar',
      initialMonth:
        typeof raw.initialMonth === 'string' && /^\d{4}-\d{2}$/.test(raw.initialMonth)
          ? raw.initialMonth
          : events?.[0]?.date.slice(0, 7),
      selectedDate:
        typeof raw.selectedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.selectedDate)
          ? raw.selectedDate
          : events?.[0]?.date,
      events,
      comparisons,
    };
  }

  if (kind === 'location') {
    const name = String(raw.name || '').trim();
    if (!name) return null;
    const coordsRaw = raw.coordinates as Record<string, unknown> | undefined;
    const lat = coordsRaw ? Number(coordsRaw.lat) : NaN;
    const lng = coordsRaw ? Number(coordsRaw.lng) : NaN;
    const coordinates =
      Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
        ? { lat, lng }
        : undefined;
    const highlights = Array.isArray(raw.highlights)
      ? raw.highlights
          .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
          .slice(0, 8)
          .map((h) => ({ label: String(h.label || '').trim(), value: String(h.value || '').trim() }))
          .filter((h) => h.label && h.value)
      : undefined;
    return {
      kind: 'location',
      name,
      address: typeof raw.address === 'string' ? raw.address : undefined,
      region: typeof raw.region === 'string' ? raw.region : undefined,
      coordinates,
      highlights,
      externalMapUrl:
        typeof raw.externalMapUrl === 'string' && /^https?:\/\//i.test(raw.externalMapUrl)
          ? raw.externalMapUrl
          : undefined,
    };
  }

  if (kind === 'math') {
    const expression = String(raw.expression || '').trim();
    if (!expression) return null;
    return {
      kind: 'math',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      expression,
      variables: Array.isArray(raw.variables)
        ? raw.variables
            .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
            .slice(0, 10)
            .map((v) => ({
              symbol: String(v.symbol || '').trim(),
              description: String(v.description || '').trim(),
              value: typeof v.value === 'string' ? v.value : undefined,
            }))
            .filter((v) => v.symbol && v.description)
        : undefined,
      steps: Array.isArray(raw.steps) ? raw.steps.map(String).filter(Boolean).slice(0, 12) : undefined,
      result: typeof raw.result === 'string' ? raw.result : undefined,
    };
  }

  if (kind === 'accordion') {
    const sections = Array.isArray(raw.sections)
      ? raw.sections
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .slice(0, 12)
          .map((s, idx) => ({
            heading: String(s.heading || s.title || '').trim(),
            summary: typeof s.summary === 'string' ? s.summary : undefined,
            body: String(s.body || s.content || '').trim(),
            defaultOpen: typeof s.defaultOpen === 'boolean' ? s.defaultOpen : idx === 0,
          }))
          .filter((s) => s.heading && s.body)
      : [];
    if (sections.length === 0) return null;
    return {
      kind: 'accordion',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      sections,
    };
  }

  if (kind === 'gallery') {
    const items = Array.isArray(raw.items)
      ? raw.items
          .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
          .slice(0, 8)
          .map((g) => ({
            title: String(g.title || 'Visual item').trim(),
            caption: typeof g.caption === 'string' ? g.caption : undefined,
            imageUrl:
              typeof g.imageUrl === 'string' &&
              (/^(https?:\/\/|\/|data:image\/)/i.test(g.imageUrl.trim()))
                ? g.imageUrl.trim()
                : undefined,
            fallbackLabel: typeof g.fallbackLabel === 'string' ? g.fallbackLabel : undefined,
          }))
          .filter((g) => g.title)
      : [];
    if (items.length === 0) return null;
    return {
      kind: 'gallery',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      items,
    };
  }

  if (kind === 'flashcards') {
    const cards = Array.isArray(raw.cards)
      ? raw.cards
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .slice(0, 20)
          .map((c) => ({
            front: String(c.front || '').trim(),
            back: String(c.back || '').trim(),
            hint: typeof c.hint === 'string' ? c.hint : undefined,
          }))
          .filter((c) => c.front && c.back)
      : [];
    if (cards.length === 0) return null;
    return { kind: 'flashcards', title: typeof raw.title === 'string' ? raw.title : undefined, cards };
  }

  if (kind === 'quiz') {
    const questions = Array.isArray(raw.questions)
      ? raw.questions
          .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
          .slice(0, 10)
          .map((q) => ({
            question: String(q.question || '').trim(),
            options: Array.isArray(q.options) ? q.options.map(String).filter(Boolean).slice(0, 6) : [],
            correctIndex: Math.max(0, Number(q.correctIndex || 0)),
            explanation: typeof q.explanation === 'string' ? q.explanation : undefined,
          }))
          .filter((q) => q.question && q.options.length >= 2)
      : [];
    if (questions.length === 0) return null;
    return { kind: 'quiz', title: typeof raw.title === 'string' ? raw.title : undefined, questions };
  }

  return null;
}

function extractChecklistFromMarkdown(markdown: string): ChecklistBlock | null {
  const matches = Array.from(markdown.matchAll(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/gm));
  if (matches.length < 3) return null;
  const steps = matches.slice(0, 12).map((m, idx) => ({
    id: `md-task-${idx + 1}`,
    step: idx + 1,
    title: m[2].trim(),
    completed: m[1].toLowerCase() === 'x',
    status: (m[1].toLowerCase() === 'x' ? 'done' : idx === 0 ? 'next' : 'pending') as 'done' | 'next' | 'pending',
  }));
  return {
    kind: 'checklist',
    title: 'Interactive Checklist',
    steps,
  };
}

function extractMathFromMarkdown(markdown: string): MathFormulaBlock | null {
  const blockMatch = /\$\$([\s\S]{2,320}?)\$\$/.exec(markdown);
  if (!blockMatch) return null;
  const expr = blockMatch[1].trim();
  if (!expr) return null;
  return {
    kind: 'math',
    title: 'Key Formula',
    expression: expr,
  };
}

function extractChartFromMarkdownTable(markdown: string, intentCategory: ResponseIntentCategory): ChartBlock | null {
  if (intentCategory !== 'finance' && intentCategory !== 'business' && intentCategory !== 'research') {
    return null;
  }
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length - 2; i++) {
    const header = lines[i]?.trim();
    const sep = lines[i + 1]?.trim();
    if (!header?.startsWith('|') || !sep?.startsWith('|') || !/---/.test(sep)) continue;

    const cols = header
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    if (cols.length < 2) continue;

    const series: Array<{ label: string; value: number }> = [];
    let unit = '';
    for (let r = i + 2; r < Math.min(lines.length, i + 12); r++) {
      const rowLine = lines[r]?.trim();
      if (!rowLine?.startsWith('|')) break;
      const cells = rowLine
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
      if (cells.length < 2) continue;
      const label = cells[0].replace(/\*\*/g, '').trim();
      if (!label || /^(total|sum)$/i.test(label)) continue;
      const rawNumCell = cells[1];
      if (!unit && /^R\s?\d/i.test(rawNumCell)) unit = 'ZAR';
      else if (!unit && /%$/.test(rawNumCell)) unit = '%';
      const cleaned = rawNumCell.replace(/[,$\sR]/g, '').replace(/%$/, '');
      const num = Number(cleaned);
      if (Number.isFinite(num) && num > 0) {
        series.push({ label, value: num });
      }
    }

    if (series.length >= 2) {
      return {
        kind: 'chart',
        chartType: 'bar',
        title: cols[1] ? `${cols[0]} vs ${cols[1]}` : 'Data Breakdown',
        unit: unit || undefined,
        series,
      };
    }
  }
  return null;
}

export function normalizeProviderResponseToUI(params: {
  userMessage: string;
  rawText: string;
  attachments?: Array<{ id: string; filename: string; mime_type: string; previewUrl?: string }>;
  hasWebSearch?: boolean;
  isCodingTool?: boolean;
  isStreaming?: boolean;
}): ResponseUIEnvelope {
  const plan = classifyResponseIntent(params.userMessage, {
    hasWebSearch: params.hasWebSearch,
    isCodingTool: params.isCodingTool,
  });

  const blocks: ResponseUIBlock[] = [];
  const followUps: Array<{ label: string; prompt: string }> = [];

  const fenceRe = /```(zapp-ui|zapp-visual|zapp-actions)\s*\n([\s\S]*?)```/g;
  let cleanMarkdown = params.rawText || '';

  cleanMarkdown = cleanMarkdown.replace(fenceRe, (_full, lang: string, body: string) => {
    const trimmed = body.trim();
    if (lang === 'zapp-actions') {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          for (const entry of parsed.slice(0, 4)) {
            if (typeof entry === 'string' && entry.trim()) {
              followUps.push({ label: entry.trim(), prompt: entry.trim() });
            } else if (entry && typeof entry === 'object') {
              const obj = entry as { label?: string; prompt?: string };
              const label = String(obj.label || obj.prompt || '').trim();
              const prompt = String(obj.prompt || obj.label || '').trim();
              if (label && prompt) followUps.push({ label, prompt });
            }
          }
        }
      } catch {
        // gracefully discard malformed follow-up JSON
      }
      return '';
    }

    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') {
            const converted = legacyVisualToResponseBlock(item as Record<string, unknown>);
            if (converted && blocks.length < 4) blocks.push(converted);
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        const converted = legacyVisualToResponseBlock(parsed as Record<string, unknown>);
        if (converted && blocks.length < 4) blocks.push(converted);
      }
    } catch {
      // Malformed JSON from a provider never crashes or leaks raw JSON clutter
    }
    return '';
  });

  // While streaming, hide an unclosed trailing zapp-ui / zapp-visual / zapp-actions fence
  if (params.isStreaming) {
    cleanMarkdown = cleanMarkdown.replace(/```(?:zapp-ui|zapp-visual|zapp-actions)[\s\S]*$/, '');
  }

  cleanMarkdown = cleanMarkdown.replace(/\n{3,}/g, '\n\n').trim();

  // Deterministic smart enrichment when AI emitted standard markdown without explicit visual fences
  if (!plan.suppressVisuals && !params.isStreaming) {
    const hasKind = (k: ResponseUIBlock['kind']) => blocks.some((b) => b.kind === k);

    if (
      (plan.category === 'planning' || plan.category === 'business' || plan.category === 'coding' || plan.category === 'general_knowledge') &&
      !hasKind('checklist')
    ) {
      const extractedChecklist = extractChecklistFromMarkdown(cleanMarkdown);
      if (extractedChecklist) blocks.push(extractedChecklist);
    }

    if (plan.category === 'math' && !hasKind('math')) {
      const extractedMath = extractMathFromMarkdown(cleanMarkdown);
      if (extractedMath) blocks.push(extractedMath);
    }

    if (
      (plan.category === 'finance' || plan.category === 'business' || plan.category === 'research') &&
      !hasKind('chart') &&
      !hasKind('finance')
    ) {
      const derivedChart = extractChartFromMarkdownTable(cleanMarkdown, plan.category);
      if (derivedChart) blocks.push(derivedChart);
    }

    const imageAtts = (params.attachments || []).filter((a) => a.mime_type.startsWith('image/') && a.previewUrl);
    if (imageAtts.length > 1 && !hasKind('gallery')) {
      blocks.push({
        kind: 'gallery',
        title: 'Referenced Images',
        items: imageAtts.slice(0, 6).map((a) => ({
          title: a.filename,
          imageUrl: a.previewUrl,
          fallbackLabel: a.filename,
        })),
      });
    }
  }

  return {
    version: 1,
    category: plan.category,
    layoutMode: plan.suppressVisuals && blocks.length === 0 ? 'conversational' : plan.layoutMode,
    renderMarkdown: cleanMarkdown.length > 0 || blocks.length === 0,
    cleanMarkdown: cleanMarkdown || params.rawText.trim(),
    blocks: blocks.slice(0, 4),
    followUps: followUps.slice(0, 4),
  };
}
