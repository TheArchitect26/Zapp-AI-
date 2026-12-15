import type { ComplianceReminder } from './types.ts';

const MANDATORY_DISCLAIMER = 'Not legal advice, verify with qualified professional.';

interface ComplianceRule {
  id: string;
  keywordGroup: string;
  title: string;
  statute: string;
  institutionName: string;
  actionSummary: string;
  patterns: RegExp[];
}

const COMPLIANCE_RULES: ComplianceRule[] = [
  {
    id: 'popia-personal-data',
    keywordGroup: 'personal data',
    title: 'POPIA Personal Data Check',
    statute: 'Protection of Personal Information Act (POPIA)',
    institutionName: 'Information Regulator (South Africa)',
    actionSummary:
      'Obtain documented consent or a written operator/data processing agreement before collecting, sharing, or storing personal information (including ID numbers, contact details, or employee records).',
    patterns: [
      /\bpersonal data\b/i,
      /\bpersonal information\b/i,
      /\bpopia\b/i,
      /\bpopi act\b/i,
      /\bdata processing agreement\b/i,
      /\binformation officer\b/i,
      /\bclient list\b/i,
      /\bid number\b/i,
      /\bprivacy policy\b/i,
      /\bdirect marketing consent\b/i,
    ],
  },
  {
    id: 'pppfa-bee-tenders',
    keywordGroup: 'tender / BEE / PPPFA',
    title: 'Public Procurement, BEE & PPPFA Check',
    statute: 'Preferential Procurement Policy Framework Act (PPPFA) & B-BBEE Act',
    institutionName: 'National Treasury (CSD & eTenders)',
    actionSummary:
      'Confirm your National Treasury CSD registration and Tax Compliance Status PIN are active, verify the 80/20 or 90/10 preference point threshold, and prepare valid B-BBEE sworn affidavits or certificates plus SBD forms (SBD 1, 4, 6.1).',
    patterns: [
      /\btenders?\b/i,
      /\be-?tenders?\b/i,
      /\bpppfa\b/i,
      /\bb-?bbee\b/i,
      /\bbbbee\b/i,
      /\bbee\b/i,
      /\bpreference points?\b/i,
      /\bcentral supplier database\b/i,
      /\bcsd\b/i,
      /\bsbd\s*(?:1|4|6\.1|8|9)\b/i,
      /\brfq\b/i,
    ],
  },
  {
    id: 'bcea-employment-contract',
    keywordGroup: 'employment contract',
    title: 'Employment Contract & BCEA Check',
    statute: 'Basic Conditions of Employment Act (BCEA)',
    institutionName: 'Department of Employment and Labour',
    actionSummary:
      'Confirm written particulars of employment match BCEA minimums: ordinary hours (max 45/week), overtime rates, annual leave (21 consecutive days / 15 working days), sick leave (30 days per 36-month cycle), family responsibility leave, and statutory notice periods.',
    patterns: [
      /\bemployment contract\b/i,
      /\bcontract of employment\b/i,
      /\bjob offer letter\b/i,
      /\boffer of employment\b/i,
      /\bemployee contract\b/i,
      /\bbcea\b/i,
      /\bnotice period\b/i,
      /\bworking hours\b/i,
    ],
  },
  {
    id: 'lra-dismissal-ccma',
    keywordGroup: 'dismissal',
    title: 'Dismissal & Fair Procedure Check',
    statute: 'Labour Relations Act (LRA)',
    institutionName: 'CCMA (Commission for Conciliation, Mediation and Arbitration)',
    actionSummary:
      'Follow both substantive and procedural fairness before dismissal or retrenchment: hold a proper disciplinary hearing or Section 189 consultation, keep written minutes, and note that employees have 30 days to refer unfair dismissal disputes to the CCMA.',
    patterns: [
      /\bdismissal\b/i,
      /\bdismiss(?:ed|ing)?\b/i,
      /\bretrench(?:ment|ed|ing)?\b/i,
      /\bunfair dismissal\b/i,
      /\bdisciplinary hearing\b/i,
      /\bccma\b/i,
      /\bsection 189\b/i,
      /\bconstructive dismissal\b/i,
    ],
  },
  {
    id: 'cipc-company-registration',
    keywordGroup: 'company registration',
    title: 'Company Registration & CIPC Filings Check',
    statute: 'Companies Act 71 of 2008',
    institutionName: 'CIPC (Companies and Intellectual Property Commission)',
    actionSummary:
      'Verify company name reservation, MOI/director details, and ensure annual returns plus Beneficial Ownership declarations are filed on time after registration to prevent deregistration.',
    patterns: [
      /\bcompany registration\b/i,
      /\bregister(?:ing)? a company\b/i,
      /\bcipc\b/i,
      /\bbizportal\b/i,
      /\bannual returns?\b/i,
      /\bbeneficial ownership\b/i,
      /\b\(pty\)\s*ltd\b/i,
      /\bcompanies act\b/i,
    ],
  },
  {
    id: 'sars-payroll-tax',
    keywordGroup: 'payroll tax',
    title: 'Payroll Tax, UIF & SDL Check',
    statute: 'Income Tax Act / Unemployment Insurance Contributions Act / SDL Act',
    institutionName: 'SARS (South African Revenue Service) & UIF',
    actionSummary:
      'Register as an employer with SARS for PAYE, deduct/match UIF (1% employee + 1% employer), check SDL (1% where annual payroll exceeds R500,000), and submit monthly EMP201 declarations by the 7th of the following month.',
    patterns: [
      /\bpayroll tax\b/i,
      /\bpayroll\b/i,
      /\bpaye\b/i,
      /\bemp201\b/i,
      /\bemp501\b/i,
      /\birp5\b/i,
      /\buif\b/i,
      /\bskills development levy\b/i,
      /\bpayslip\b/i,
    ],
  },
];

export function evaluateComplianceReminders(userText: string, assistantText = ''): ComplianceReminder[] {
  const combined = `${userText || ''}\n${assistantText || ''}`.trim();
  if (!combined) return [];

  const matched: ComplianceReminder[] = [];
  const seenIds = new Set<string>();

  for (const rule of COMPLIANCE_RULES) {
    if (seenIds.has(rule.id)) continue;
    const hit = rule.patterns.some((re) => re.test(combined));
    if (hit) {
      seenIds.add(rule.id);
      matched.push({
        id: rule.id,
        keywordGroup: rule.keywordGroup,
        title: rule.title,
        statute: rule.statute,
        institutionName: rule.institutionName,
        actionSummary: rule.actionSummary,
        disclaimer: MANDATORY_DISCLAIMER,
      });
    }
  }

  return matched.slice(0, 4);
}
