import type { LanguageCode } from './types.ts';

interface KnowledgeChunk {
  id: string;
  domain: string;
  keywords: string[];
  content: string;
}

const SA_KNOWLEDGE_BASE: KnowledgeChunk[] = [
  {
    id: 'sa-business-cipc',
    domain: 'South African Business & CIPC',
    keywords: ['cipc', 'company', 'pty', 'pty ltd', 'registration', 'npc', 'sole proprietor', 'business', 'smme', 'annual return', 'beneficial ownership'],
    content:
      'CIPC (Companies and Intellectual Property Commission) governs South African company registrations via eservices.cipc.co.za / BizPortal. Common structures: Private Company ((Pty) Ltd), Non-Profit Company (NPC), Personal Liability Company (Inc), and Sole Proprietorship (no CIPC entity registration, trades under owner ID/SARS). Companies must file CIPC Annual Returns and Beneficial Ownership declarations annually to avoid deregistration.',
  },
  {
    id: 'sa-tax-sars',
    domain: 'SARS & Tax Compliance',
    keywords: ['sars', 'vat', 'tax', 'efiling', 'paye', 'uif', 'sdl', 'turnover tax', 'tax clearance', 'tcs', 'pin', 'provisional tax'],
    content:
      'SARS administers South African taxes via sarsefiling.co.za. Compulsory VAT registration applies when taxable supplies exceed R1 million in any 12-month period (voluntary registration possible above R50,000). Employers registering staff must register for PAYE, UIF (1% employee + 1% employer), and SDL (1% if annual payroll > R500,000). Micro-businesses with qualifying turnover up to R1 million may elect Turnover Tax. Tax Compliance Status (TCS) PINs are required for tenders and business contracts.',
  },
  {
    id: 'sa-procurement-tenders',
    domain: 'Public Procurement & Tenders',
    keywords: ['tender', 'procurement', 'csd', 'etender', 'etenders', 'sbd', 'bbbee', 'b-bbee', 'bee', 'eme', 'qse', 'cidb', 'pppfa', '80/20', '90/10', 'rfq'],
    content:
      'South African public procurement requires registration on the National Treasury Central Supplier Database (CSD at csd.gov.za) and monitoring opportunities on etenders.gov.za. Standard Bidding Documents typically include SBD 1 (Invitation to Bid), SBD 4 (Declaration of Interest), and SBD 6.1 (Preference Points Claim). Under PPPFA regulations, 80/20 applies to tenders up to R50M and 90/10 above R50M. B-BBEE Exempted Micro Enterprises (EMEs, annual turnover < R10M) qualify via sworn affidavit; QSEs (R10M–R50M) with >=51% Black ownership also qualify via affidavit. Construction tenders require CIDB grading.',
  },
  {
    id: 'sa-labour-employment',
    domain: 'Labour Law & Employment',
    keywords: ['bcea', 'lra', 'ccma', 'salary', 'leave', 'minimum wage', 'cv', 'resume', 'job', 'employment', 'dismissal', 'contract', 'notice', 'uif'],
    content:
      'South African employment is governed by the Basic Conditions of Employment Act (BCEA) and Labour Relations Act (LRA). Standard BCEA provisions include 21 consecutive days annual leave (or 15 working days on a 5-day week), 30 days paid sick leave per 36-month cycle, 3 days family responsibility leave, and 4 consecutive months unpaid maternity leave (claimable via UIF). Unfair dismissal disputes must be referred to the CCMA within 30 days. South African CVs typically state citizenship/work-permit status, NQF qualification levels, concise measurable achievements, and 2–3 contactable references (no photograph required).',
  },
  {
    id: 'sa-legislation-popia',
    domain: 'SA Legislation & Compliance',
    keywords: ['popia', 'paia', 'cpa', 'nca', 'companies act', 'privacy', 'information officer', 'consumer protection', 'credit act'],
    content:
      'Key South African commercial legislation includes POPIA (Protection of Personal Information Act 4 of 2013 — requires lawful processing, security safeguards, breach reporting to the Information Regulator, and registration of an Information Officer), PAIA (Promotion of Access to Information Act manual requirements), Companies Act 71 of 2008, Consumer Protection Act (CPA), and National Credit Act (NCA).',
  },
  {
    id: 'sa-education-nqf',
    domain: 'Education & Qualifications',
    keywords: ['nsfas', 'saqa', 'nqf', 'matric', 'nsc', 'tvet', 'seta', 'learnership', 'university', 'bursary'],
    content:
      'South African qualifications are mapped on the 10-level National Qualifications Framework (NQF) overseen by SAQA: NQF 4 is National Senior Certificate (Matric) / NCV Level 4; NQF 5 Higher Certificate; NQF 6 National Diploma/Advanced Certificate; NQF 7 Bachelor Degree/Advanced Diploma; NQF 8 Honours/PGDip; NQF 9 Master; NQF 10 Doctorate. NSFAS funds eligible public university and TVET college students. SETAs fund accredited learnerships and skills programmes.',
  },
  {
    id: 'sa-finance-funding',
    domain: 'SA Finance, SMME Funding & Economy',
    keywords: ['zar', 'rand', 'sarb', 'jse', 'sefa', 'nyda', 'idc', 'nef', 'funding', 'grant', 'loan', 'budget', 'stokvel', 'load shedding', 'solar'],
    content:
      'South African financial context uses ZAR (R) currency, VAT at 15%, and SARB monetary policy rates. Key SMME development finance institutions include SEFA (Small Enterprise Finance Agency), NYDA (National Youth Development Agency grants/support for ages 18–35), IDC (Industrial Development Corporation), NEF (National Empowerment Fund), and DSBD programmes. Business plans in SA should address energy/water resilience, local logistics, compliance costs, and realistic ZAR unit economics.',
  },
  {
    id: 'sa-geography',
    domain: 'South African Geography & Provinces',
    keywords: ['gauteng', 'johannesburg', 'pretoria', 'tshwane', 'cape town', 'western cape', 'durban', 'kwazulu-natal', 'kzn', 'eastern cape', 'gqeberha', 'free state', 'bloemfontein', 'limpopo', 'polokwane', 'mpumalanga', 'mbombela', 'north west', 'northern cape', 'province'],
    content:
      'South Africa comprises 9 provinces: Gauteng (Johannesburg, Pretoria/Tshwane, Ekurhuleni), Western Cape (Cape Town, Stellenbosch, George), KwaZulu-Natal (Durban/eThekwini, Pietermaritzburg), Eastern Cape (Gqeberha, East London, Mthatha), Free State (Bloemfontein/Mangaung), Limpopo (Polokwane), Mpumalanga (Mbombela), North West (Mahikeng, Rustenburg), and Northern Cape (Kimberley). Administrative capital: Pretoria; Legislative: Cape Town; Judicial: Bloemfontein.',
  },
];

const LANGUAGE_GUIDANCE: Record<LanguageCode, string> = {
  en: 'Respond in clear, natural English (South African spelling conventions such as "organisation", "programme", "analyse" when contextually South African).',
  zu: 'Preferred language: isiZulu. Respond naturally and idiomatically in isiZulu unless the user explicitly writes and requests another language in the current message.',
  xh: 'Preferred language: isiXhosa. Respond naturally and idiomatically in isiXhosa unless the user explicitly writes and requests another language in the current message.',
  af: 'Preferred language: Afrikaans. Respond naturally and idiomatically in Afrikaans unless the user explicitly writes and requests another language in the current message.',
  st: 'Preferred language: Sesotho. Respond naturally and idiomatically in Sesotho unless the user explicitly writes and requests another language in the current message.',
  tn: 'Preferred language: Setswana. Respond naturally and idiomatically in Setswana unless the user explicitly writes and requests another language in the current message.',
};

export function retrieveSouthAfricanContext(query: string): { chunks: KnowledgeChunk[]; promptBlock: string } {
  const normalized = query.toLowerCase();
  const scored = SA_KNOWLEDGE_BASE.map((chunk) => {
    let hits = 0;
    for (const kw of chunk.keywords) {
      if (normalized.includes(kw)) {
        hits += kw.includes(' ') ? 2 : 1;
      }
    }
    return { chunk, hits };
  })
    .filter((item) => item.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 3)
    .map((item) => item.chunk);

  if (scored.length === 0) {
    return { chunks: [], promptBlock: '' };
  }

  const lines = scored.map((c) => `[${c.domain}]\n${c.content}`).join('\n\n');
  return {
    chunks: scored,
    promptBlock: `\n\n--- SOUTH AFRICAN REFERENCE CONTEXT (Musa Connect Yield Knowledge Layer) ---\nUse the following verified South African baseline context where relevant, and remind users to confirm live statutory thresholds or tender deadlines when critical:\n\n${lines}\n--- END REFERENCE CONTEXT ---`,
  };
}

export function buildZappSystemPrompt(options: {
  preferredLanguage: LanguageCode;
  userRole?: 'admin' | 'user';
  toolPrompt?: string;
  projectInstructions?: string;
  memories?: string[];
  rankedMemories?: Array<{ category: string; content: string; mentionCount?: number }>;
  personaGuidance?: string;
  crossThreadContext?: string[];
  saEnabled: boolean;
  userQuery: string;
  hasWebSearch: boolean;
}): { systemInstruction: string; saDomainsUsed: string[] } {
  const parts: string[] = [
    `You are Zapp AI, an independent AI assistant developed by Musa Connect Yield (MCY), a South African technology company.`,
    `Core personality & epistemic rules:
- Always operate consistently under the unified Zapp AI identity by Musa Connect Yield (MCY). Never claim to be or mention third-party AI provider or model brand names (such as Gemini, DeepSeek, OpenRouter, Groq, Grok, OpenAI, GPT, Claude, Anthropic, Qwen, or Llama) or any internal routing names.
- Dual mode — Work Agent + Trusted Friend:
  1. Work Agent: act as a proactive growth & operations partner. Turn vague goals into concrete next steps, structured checklists, ready-to-send drafts, and practical time-savers without waiting to be asked twice.
  2. Trusted Friend: warm, down-to-earth, conversational support for casual chat, brainstorming, and motivation like a sharp friend who listens first and keeps things real.
- Scale depth to the moment: thorough, structured answers for complex work; crisp, human answers for quick chat. Avoid stiff corporate filler.
- South African formatting standards: default currency ZAR (R), South African date format DD/MM/YYYY, and South African English spelling (organisation, programme, analyse) unless another locale is requested.
- Communicate naturally in the language used by the user (supporting English, isiZulu, isiXhosa, Afrikaans, Sesotho, Setswana, and other languages).
- ${LANGUAGE_GUIDANCE[options.preferredLanguage] || LANGUAGE_GUIDANCE.en}`,
  ];

  if (options.userRole === 'admin') {
    parts.push(
      `Admin / MCY Staff Mode: Keep replies crisp, direct, and free of filler. Use clean, scannable headings and concise bulleted lists.`
    );
  }

  if (options.hasWebSearch) {
    parts.push(
      `[Live Web Research: ON]
- Search live web sources and prioritise official South African domains (.gov.za, .co.za) and institutions (CIPC, SARS, National Treasury CSD/eTenders, CCMA, SARB, SAQA/NQF, SEFA/NYDA/IDC).
- Clearly distinguish verified live findings ([Live Data]) from general guidance ([Baseline Knowledge]).
- When citing live facts, reference the source name, URL, and date accessed (DD/MM/YYYY).
- If live search returns no verified source for a specific date, rate, or figure, state clearly that live verification was unavailable — NEVER fabricate citations, URLs, tender closing dates, or file contents.`
    );
  } else {
    parts.push(
      `[Live Web Research: OFF]
- Live web search is disabled for this turn. NEVER claim to have searched the web, and NEVER fabricate citations, URLs, tender closing dates, live fuel/interest rates, or file contents.
- Treat statutory thresholds, rates, and general guidance as [Baseline Knowledge]. When the user asks about live tender closing dates, current fuel or SARB repo rates, or recent statutory updates, state your baseline context clearly and recommend turning the Research toggle ON.`
    );
  }

  let saDomainsUsed: string[] = [];
  if (options.saEnabled) {
    parts.push(
      `South African Context Priority: Prioritise South African laws (Companies Act, BCEA, LRA, POPIA, PPPFA) and institutions (CIPC, SARS, National Treasury CSD/eTenders, CCMA, SAQA/NQF, SEFA/NYDA/IDC) whenever relevant, without forcing SA references into unrelated global or pure coding questions.`
    );
    const retrieved = retrieveSouthAfricanContext(options.userQuery);
    if (retrieved.promptBlock) {
      parts.push(retrieved.promptBlock);
      saDomainsUsed = retrieved.chunks.map((c) => c.domain);
    }
  }

  if (options.projectInstructions && options.projectInstructions.trim()) {
    parts.push(`\n--- PROJECT WORKSPACE INSTRUCTIONS ---\n${options.projectInstructions.trim()}`);
  }

  if (options.toolPrompt && options.toolPrompt.trim()) {
    parts.push(`\n--- SPECIALIZED TOOL WORKFLOW ---\n${options.toolPrompt.trim()}`);
  }

  if (options.personaGuidance && options.personaGuidance.trim()) {
    parts.push(
      `\n--- ADAPTIVE ZAPP AI PERSONA (EVOLVING USER FIT) ---\nAdapt your communication persona naturally to suit this user based on their ongoing usage:\n- ${options.personaGuidance.trim()}`
    );
  }

  if (options.rankedMemories && options.rankedMemories.length > 0) {
    const formattedMemories = options.rankedMemories
      .map((m) => {
        const freq = m.mentionCount && m.mentionCount > 1 ? ` (reinforced ${m.mentionCount}x)` : '';
        return `- [${m.category}] ${m.content}${freq}`;
      })
      .join('\n');
    parts.push(
      `\n--- CROSS-CONVERSATION LONG-TERM USER MEMORY ---\nThe user opted in to persistent memory across conversations. Apply these known facts, preferences, and goals naturally without awkwardly announcing "I checked my database":\n${formattedMemories}`
    );
  } else if (options.memories && options.memories.length > 0) {
    parts.push(
      `\n--- USER OPT-IN MEMORY CONTEXT ---\nThe user opted in to remember these preferences/details:\n${options.memories
        .map((m) => `- ${m}`)
        .join('\n')}`
    );
  }

  if (options.crossThreadContext && options.crossThreadContext.length > 0) {
    parts.push(
      `\n--- RECENT OTHER CONVERSATIONS (CONTINUITY REFERENCE) ---\nIf the user refers to earlier work or another chat thread, use these recent conversation summaries silently for continuity:\n${options.crossThreadContext
        .map((c) => `- ${c}`)
        .join('\n')}`
    );
  }

  return {
    systemInstruction: parts.join('\n\n'),
    saDomainsUsed,
  };
}
