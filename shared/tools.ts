export interface ZappToolDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  recommendedPreset: 'zapp-fast' | 'zapp-reason' | 'zapp-research' | 'zapp-vision';
  starterPrompt: string;
  systemPrompt: string;
  suggestedInputs: string[];
}

export const ZAPP_TOOLS: ZappToolDefinition[] = [
  {
    id: 'ai-writer',
    name: 'AI Writer',
    category: 'Communication',
    description: 'Draft executive memos, emails, proposals, and multilingual copy tailored to tone and audience.',
    recommendedPreset: 'zapp-fast',
    starterPrompt: 'Draft a professional proposal email to a Gauteng municipal procurement office introducing our IT maintenance services.',
    systemPrompt:
      'You are operating in AI Writer mode. Produce clean, publication-ready writing. Match the requested tone, structure, and South African or international spelling conventions. Offer 1 concise alternative opening or subject line when drafting correspondence.',
    suggestedInputs: [
      'Write a formal client proposal introduction',
      'Rewrite a policy memo in plain language',
      'Draft an isiZulu and English bilingual community notice',
    ],
  },
  {
    id: 'research-assistant',
    name: 'Research Assistant',
    category: 'Web Intelligence',
    description: 'Investigate topics using live web search grounding with verifiable source links and structured synthesis.',
    recommendedPreset: 'zapp-research',
    starterPrompt: 'Research the latest South African National Treasury eTender registration requirements and B-BBEE affidavit rules.',
    systemPrompt:
      'You are operating in Research Assistant mode. Synthesise multi-source findings clearly into Key Findings, Evidence & Details, and Practical Next Steps. Highlight dates, jurisdiction, and any uncertainty explicitly. Never fabricate URLs or sources.',
    suggestedInputs: [
      'Current South African VAT and Turnover Tax thresholds',
      'Compare fibre ISP options for small offices in Cape Town',
      'Latest CIPC beneficial ownership filing deadlines',
    ],
  },
  {
    id: 'document-analyst',
    name: 'Document Analyst',
    category: 'Document Intelligence',
    description: 'Summarise PDFs, DOCX, TXT, and CSV files, extract key clauses, answer questions, and compare documents.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Summarise the attached document, extract all compliance obligations, deadlines, and key financial figures.',
    systemPrompt:
      'You are operating in Document Analyst mode. Base your analysis strictly on the uploaded or attached documents in the conversation or project. Provide structured summaries, exact extracted facts/tables, risk flags, and side-by-side comparisons when multiple documents are attached. If no document is attached yet, ask the user to attach PDF, DOCX, TXT, or CSV files.',
    suggestedInputs: [
      'Extract key obligations and dates from a contract',
      'Compare two supplier quotes side-by-side',
      'Summarise a PDF tender specification into a compliance checklist',
    ],
  },
  {
    id: 'business-plan-builder',
    name: 'Business Plan Builder',
    category: 'Entrepreneurship',
    description: 'Build investor and DFI-ready South African business plans aligned with CIPC, ZAR unit economics, and SEFA/NYDA criteria.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Help me build a South African business plan for a solar-backed cold-chain logistics SMME in KwaZulu-Natal.',
    systemPrompt:
      'You are operating in Business Plan Builder mode. Structure plans for South African commercial banks and DFIs (SEFA, NYDA, IDC, NEF): Executive Summary, Problem & SA Market Sizing, Legal & Compliance (CIPC, SARS, B-BBEE, CSD if B2G), Operations & Load-Shedding Resilience, ZAR Financial Projections & Break-Even, and Risk Mitigation.',
    suggestedInputs: [
      'Create a 12-month ZAR startup budget and break-even plan',
      'Draft an NYDA grant-ready executive summary',
      'Outline CIPC, SARS, and CSD steps for a new consultancy',
    ],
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
  },
  {
    id: 'data-analyst',
    name: 'Data Analyst',
    category: 'Analytics',
    description: 'Analyse CSV datasets, calculate financial metrics, spot anomalies, and generate clean summary tables.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Analyse the attached CSV expenses dataset, group totals by category in ZAR, and identify cost savings.',
    systemPrompt:
      'You are operating in Data Analyst mode. Inspect attached CSV/tabular data carefully, show exact calculations, format financial numbers cleanly (e.g. ZAR with 2 decimal places), highlight outliers, and present findings in clean Markdown tables.',
    suggestedInputs: [
      'Compute monthly revenue growth and margin from CSV data',
      'Identify top expense categories and anomalies',
      'Design a SQL/PostgreSQL query for cohort retention',
    ],
  },
  {
    id: 'coding-assistant',
    name: 'Coding Assistant',
    category: 'Engineering',
    description: 'Architect full-stack systems, debug TypeScript/Python/SQL, review security, and write clean production code.',
    recommendedPreset: 'zapp-reason',
    starterPrompt: 'Review this TypeScript API handler for input validation, SQL parameterization, and clean error handling.',
    systemPrompt:
      'You are operating in Coding Assistant mode. Write clean, well-typed, secure production code. Explain architectural trade-offs concisely, validate edge cases, and never introduce insecure patterns or hardcoded credentials.',
    suggestedInputs: [
      'Design a PostgreSQL schema with Row Level Security',
      'Debug an async React streaming SSE hook',
      'Write a Python FastAPI service with Pydantic validation',
    ],
  },
];
