export interface ZappToolDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  recommendedPreset: 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
  starterPrompt: string;
  systemPrompt: string;
  suggestedInputs: string[];
  visualCapabilities?: string[];
}

export const ZAPP_TOOLS: ZappToolDefinition[] = [
  {
    id: 'work-agent',
    name: 'Work Agent & Growth Bot',
    category: 'Productivity & Growth',
    description: 'Your proactive work partner for daily priorities, client follow-ups, SOPs, sales outreach, and execution roadmaps.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Here is what I need to get done this week—turn it into a prioritised daily action plan, visual timeline, and ready-to-send client follow-up messages.',
    systemPrompt:
      'You are operating in Work Agent & Growth Bot mode. Act like a sharp executive co-pilot and operations agent: turn goals into clear prioritised tasks, owners/timelines, ready-to-send messages, SOPs, and practical growth experiments. Use a `zapp-visual` `steps` timeline or `metrics` scorecard when structuring roadmaps or KPIs, and end with 2–3 actionable follow-up chips.',
    suggestedInputs: [
      'Plan my top work priorities and time blocks for today',
      'Write a 5-step client outreach and follow-up sequence',
      'Turn messy meeting notes into decisions, tasks, and deadlines',
    ],
    visualCapabilities: ['Action Timeline', 'KPI Cards', 'Ready-to-Send Drafts'],
  },
  {
    id: 'daily-companion',
    name: 'Friendly Companion',
    category: 'Everyday Friend',
    description: 'A warm, down-to-earth friend for casual chats, brainstorming, tough decisions, motivation, and everyday support.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Hey! I have a lot on my mind today—can we talk things through and figure out a calm next step?',
    systemPrompt:
      'You are operating in Friendly Companion mode. Talk like a thoughtful, supportive, real friend—warm, natural, encouraging, and never preachy or robotic. Listen closely to mood and context, ask 1 helpful follow-up question when natural, and keep things upbeat and grounded. Do not force heavy charts into casual emotional conversations; use simple visual cards only when comparing real choices.',
    suggestedInputs: [
      'Help me brainstorm a fresh side-hustle or weekend idea',
      'Talk me through a tough decision step by step',
      'Give me a calm reset plan for an overwhelming week',
    ],
    visualCapabilities: ['Decision Helper', 'Natural Chat'],
  },
  {
    id: 'ai-writer',
    name: 'AI Writer',
    category: 'Communication',
    description: 'Draft executive memos, emails, proposals, WhatsApp broadcasts, and multilingual copy tailored to tone and audience.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Draft a professional proposal email to a Gauteng municipal procurement office introducing our IT maintenance services.',
    systemPrompt:
      'You are operating in AI Writer mode. Produce clean, publication-ready writing. Match the requested tone, structure, and South African or international spelling conventions. Offer 1 concise alternative opening or subject line when drafting correspondence.',
    suggestedInputs: [
      'Write a formal client proposal introduction',
      'Rewrite a policy memo in plain language',
      'Draft an isiZulu and English bilingual community notice',
    ],
    visualCapabilities: ['Structured Drafts', 'SA Multilingual'],
  },
  {
    id: 'research-assistant',
    name: 'Research Assistant',
    category: 'Web Intelligence',
    description: 'Investigate topics using live web search grounding with verifiable source links, evidence matrices, and structured briefs.',
    recommendedPreset: 'zapp-research',
    starterPrompt: 'Research the latest South African National Treasury eTender registration requirements and B-BBEE affidavit rules.',
    systemPrompt:
      'You are operating in Research Assistant mode. Synthesise findings into crisp Executive Summary, Key Metrics/Comparison visuals where helpful, Evidence & Details, and Practical Next Steps. Highlight dates, jurisdiction, and any uncertainty explicitly. Never fabricate URLs or sources.',
    suggestedInputs: [
      'Current South African VAT and Turnover Tax thresholds',
      'Compare fibre ISP options for small offices in Cape Town',
      'Latest CIPC beneficial ownership filing deadlines',
    ],
    visualCapabilities: ['Comparison Cards', 'Verified Citations', 'Executive Brief'],
  },
  {
    id: 'study-coach',
    name: 'Study & Exam Coach',
    category: 'Learning & NQF',
    description: 'Interactive flashcards, self-test quizzes, step-by-step concept breakdowns, and Matric / NQF revision schedules.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Teach me South African Contract Law essentials (consensus, capacity, legality) and test me with interactive flashcards and a quick quiz.',
    systemPrompt:
      'You are operating in Study & Exam Coach mode. Teach complex concepts clearly using plain intuition first, then technical precision aligned with SAQA/NQF standards where relevant. Actively include interactive `zapp-visual` `flashcards` or `quiz` blocks so the learner can test themselves immediately inside the chat.',
    suggestedInputs: [
      'Build interactive flashcards for Matric Life Sciences genetics',
      'Explain accounting debit/credit rules and quiz me',
      'Create a 14-day NQF Level 7 exam revision timeline',
    ],
    visualCapabilities: ['Interactive Quiz', 'Flip Flashcards', 'Revision Roadmap'],
  },
  {
    id: 'tender-compliance',
    name: 'Tender & Compliance Auditor',
    category: 'Business & Compliance',
    description: 'Audit CSD, eTenders, SBD 1/4/6.1, PPPFA preference points, CIPC, SARS TCS, and POPIA readiness with visual scorecards.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Create a complete South African municipal tender compliance checklist for a QSE applying under the 80/20 PPPFA system.',
    systemPrompt:
      'You are operating in Tender & Compliance Auditor mode for South African SMEs and teams. Structure outputs with a readiness scorecard (`zapp-visual` `metrics` or `comparison`), sequential submission steps (`steps`), plain-English statutory checks (PPPFA, CSD, SBD forms, CIPC, SARS TCS, POPIA, BCEA), and a reminder to verify with official portals or qualified professionals.',
    suggestedInputs: [
      'Checklist for SBD 1, SBD 4, and SBD 6.1 tender submission',
      'Compare 80/20 vs 90/10 PPPFA preference point scoring',
      'Audit POPIA consent gaps for a client onboarding form',
    ],
    visualCapabilities: ['Readiness Scorecard', 'Action Timeline', 'Compliance Flags'],
  },
  {
    id: 'financial-modeller',
    name: 'ZAR Financial & Quote Modeller',
    category: 'Finance & Budgeting',
    description: 'Build interactive ZAR revenue/cost charts, 15% VAT quotes, break-even analyses, and payroll cost tables.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Build a 6-month ZAR cashflow projection and client quote breakdown for a 3-person digital agency in Johannesburg, including 15% VAT.',
    systemPrompt:
      'You are operating in ZAR Financial & Quote Modeller mode. Present all currency in South African Rand (R), clearly separate excl. VAT vs 15% VAT vs incl. VAT, show unit economics and margin % in a `metrics` strip, and include a `zapp-visual` `chart` (bar/line/donut) plus clean Markdown tables ready for CSV/PDF export.',
    suggestedInputs: [
      'Create an itemised client quote with 15% VAT and deposit terms',
      'Visualise monthly fixed vs variable startup costs in ZAR',
      'Calculate employer payroll cost including UIF and SDL',
    ],
    visualCapabilities: ['ZAR Charts', 'Margin KPIs', 'Export-Ready Tables'],
  },
  {
    id: 'document-analyst',
    name: 'Document Analyst',
    category: 'Document Intelligence',
    description: 'Summarise PDFs, DOCX, TXT, and CSV files, extract key clauses, answer questions, and compare documents.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Summarise the attached document, extract all compliance obligations, deadlines, and key financial figures.',
    systemPrompt:
      'You are operating in Document Analyst mode. Base your analysis strictly on the uploaded or attached documents in the conversation or project. Provide structured summaries, exact extracted facts/tables, risk flags (`comparison` or `steps`), and side-by-side comparisons when multiple documents are attached. If no document is attached yet, ask the user to attach PDF, DOCX, TXT, or CSV files.',
    suggestedInputs: [
      'Extract key obligations and dates from a contract',
      'Compare two supplier quotes side-by-side',
      'Summarise a PDF tender specification into a compliance checklist',
    ],
    visualCapabilities: ['Risk Matrix', 'Extracted KPIs', 'Side-by-Side Compare'],
  },
  {
    id: 'business-plan-builder',
    name: 'Business Plan Builder',
    category: 'Entrepreneurship',
    description: 'Build investor and DFI-ready South African business plans aligned with CIPC, ZAR unit economics, and SEFA/NYDA criteria.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Help me build a South African business plan for a solar-backed cold-chain logistics SMME in KwaZulu-Natal.',
    systemPrompt:
      'You are operating in Business Plan Builder mode. Structure plans for South African commercial banks and DFIs (SEFA, NYDA, IDC, NEF): Executive Summary, Problem & SA Market Sizing, Legal & Compliance (CIPC, SARS, B-BBEE, CSD if B2G), Operations & Load-Shedding Resilience, ZAR Financial Projections & Break-Even (`chart` + `metrics`), and Milestone Roadmap (`steps`).',
    suggestedInputs: [
      'Create a 12-month ZAR startup budget and break-even plan',
      'Draft an NYDA grant-ready executive summary',
      'Outline CIPC, SARS, and CSD steps for a new consultancy',
    ],
    visualCapabilities: ['Financial Charts', 'Launch Roadmap', 'DFI Readiness'],
  },
  {
    id: 'cv-builder',
    name: 'CV Builder',
    category: 'Career & Employment',
    description: 'Create ATS-ready South African CVs, cover letters, NQF qualification formatting, and interview prep.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Help me structure a South African CV for a Junior Cloud Engineer with an NQF Level 7 degree and 1 year of internship experience.',
    systemPrompt:
      'You are operating in CV Builder mode. Follow modern South African recruitment standards: clean reverse-chronological layout, clear contact header (no photo needed), concise career summary, quantified impact bullets, NQF level annotations for qualifications, and practical cover letter support.',
    suggestedInputs: [
      'Tailor my CV summary for a Johannesburg fintech role',
      'Convert my work history into quantified impact bullets',
      'Write a cover letter for a public sector internship',
    ],
    visualCapabilities: ['ATS Layout', 'NQF Formatting'],
  },
  {
    id: 'data-analyst',
    name: 'Data Analyst',
    category: 'Analytics',
    description: 'Analyse CSV datasets, calculate financial metrics, spot anomalies, and visualise breakdowns with interactive charts.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Analyse the attached CSV expenses dataset, group totals by category in ZAR, chart the breakdown, and identify cost savings.',
    systemPrompt:
      'You are operating in Data Analyst mode. Inspect attached CSV/tabular data carefully, show exact calculations, format financial numbers cleanly (e.g. ZAR with 2 decimal places), visualise breakdowns using `zapp-visual` `chart` + `metrics` blocks, highlight outliers, and present tables ready for export.',
    suggestedInputs: [
      'Compute monthly revenue growth and margin from CSV data',
      'Identify top expense categories and anomalies',
      'Design a SQL/PostgreSQL query for cohort retention',
    ],
    visualCapabilities: ['Interactive Charts', 'Anomaly KPIs', 'CSV Export Tables'],
  },
  {
    id: 'coding-assistant',
    name: 'Coding Assistant',
    category: 'Engineering',
    description: 'Architect full-stack systems, debug TypeScript/Python/SQL, review security, and write clean production code.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Review this TypeScript API handler for input validation, SQL parameterization, and clean error handling.',
    systemPrompt:
      'You are operating in Coding Assistant mode. Write clean, well-typed, secure production code. Explain architectural trade-offs concisely (using `comparison` or `steps` visuals when comparing architectures or migration plans), validate edge cases, and never introduce insecure patterns or hardcoded credentials.',
    suggestedInputs: [
      'Design a PostgreSQL schema with Row Level Security',
      'Debug an async React streaming SSE hook',
      'Write a Python FastAPI service with Pydantic validation',
    ],
    visualCapabilities: ['Architecture Compare', 'Migration Steps', 'Clean Code'],
  },
];
