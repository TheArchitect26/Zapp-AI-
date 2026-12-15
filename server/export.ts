import PDFDocument from 'pdfkit';
import { formatSaDate } from './tracker.ts';
import type {
  Citation,
  ComplianceReminder,
  ExportFormat,
  KnowledgeMode,
  ProjectTask,
  SessionHandoffSummary,
} from './types.ts';

export interface ExportPayloadInput {
  format: ExportFormat;
  sourceType: 'message' | 'handoff' | 'tracker';
  title: string;
  conversationTitle?: string | null;
  projectTitle?: string | null;
  markdownContent: string;
  knowledgeMode?: KnowledgeMode;
  citations?: Citation[];
  complianceReminders?: ComplianceReminder[];
  tasks?: ProjectTask[];
  handoff?: SessionHandoffSummary;
  createdAt?: string;
}

interface ParsedMarkdownTable {
  headers: string[];
  rows: string[][];
}

interface ParsedSection {
  heading: string;
  items: string[];
}

function escapeCsvCell(raw: string): string {
  let val = String(raw ?? '').replace(/\r?\n/g, ' ').trim();
  // Neutralize Excel formula injection unless it's a strict signed numeric value like -125.00
  if (/^[=+\-@\t]/.test(val) && !/^-\d+(?:[.,]\d+)?$/.test(val)) {
    val = `'${val}`;
  }
  if (/[",\n\r]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function formatCellDatesSa(val: string): string {
  // Convert standalone ISO dates YYYY-MM-DD inside cell values to SA DD/MM/YYYY
  return val.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_m, y, mo, d) => `${d}/${mo}/${y}`);
}

export function extractMarkdownTables(markdown: string): ParsedMarkdownTable[] {
  const lines = markdown.split(/\r?\n/);
  const tables: ParsedMarkdownTable[] = [];

  let i = 0;
  while (i < lines.length - 1) {
    const headerLine = lines[i]?.trim() || '';
    const sepLine = lines[i + 1]?.trim() || '';

    if (
      headerLine.includes('|') &&
      /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(sepLine)
    ) {
      const splitRow = (line: string) =>
        line
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => formatCellDatesSa(c.trim()));

      const headers = splitRow(headerLine);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]?.trim() || '';
        if (!rowLine || !rowLine.includes('|')) break;
        const cells = splitRow(rowLine);
        while (cells.length < headers.length) cells.push('');
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      if (headers.length > 0 && rows.length > 0) {
        tables.push({ headers, rows });
      }
    } else {
      i += 1;
    }
  }
  return tables;
}

function sanitizeVisualBlocksForExport(markdown: string): string {
  return String(markdown || '')
    .replace(/```zapp-actions\s*[\s\S]*?```/gi, '')
    .replace(/```zapp-visual\s*([\s\S]*?)```/gi, (_m, jsonRaw: string) => {
      try {
        const parsed = JSON.parse(jsonRaw.trim()) as {
          kind?: string;
          title?: string;
          items?: Array<{ label?: string; value?: string; delta?: string }>;
          series?: Array<{ label?: string; value?: number }>;
          unit?: string;
          steps?: Array<{ step?: number | string; title?: string; detail?: string; timeframe?: string }>;
          options?: Array<{ name?: string; verdict?: string }>;
        };
        const out: string[] = [];
        if (parsed.title) out.push(`### ${parsed.title}`);
        if (parsed.kind === 'metrics' && Array.isArray(parsed.items)) {
          for (const it of parsed.items) {
            out.push(`- ${it.label || 'Metric'}: ${it.value || ''}${it.delta ? ` (${it.delta})` : ''}`);
          }
        } else if (parsed.kind === 'chart' && Array.isArray(parsed.series)) {
          const u = parsed.unit ? ` ${parsed.unit}` : '';
          for (const pt of parsed.series) {
            out.push(`- ${pt.label || 'Item'}: ${pt.value ?? 0}${u}`);
          }
        } else if (parsed.kind === 'steps' && Array.isArray(parsed.steps)) {
          for (const st of parsed.steps) {
            out.push(`- Step ${st.step ?? ''}: ${st.title || ''}${st.timeframe ? ` [${st.timeframe}]` : ''} — ${st.detail || ''}`);
          }
        } else if (parsed.kind === 'comparison' && Array.isArray(parsed.options)) {
          for (const opt of parsed.options) {
            out.push(`- ${opt.name || 'Option'}${opt.verdict ? `: ${opt.verdict}` : ''}`);
          }
        }
        return out.join('\n');
      } catch {
        return '';
      }
    })
    .trim();
}

export function extractStructuredSections(markdown: string): {
  sections: ParsedSection[];
  checklistItems: Array<{ checked: boolean; text: string }>;
} {
  const lines = sanitizeVisualBlocksForExport(markdown).split(/\r?\n/);
  const sections: ParsedSection[] = [];
  const checklistItems: Array<{ checked: boolean; text: string }> = [];
  let current: ParsedSection = { heading: 'Summary', items: [] };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^\|?\s*:?-{2,}:?/.test(line)) continue;

    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      if (current.items.length > 0) sections.push(current);
      current = { heading: headingMatch[1].replace(/[*_`]/g, '').trim(), items: [] };
      continue;
    }

    const checkMatch = line.match(/^[-*]\s+\[([ xX~])\]\s+(.+)$/);
    if (checkMatch) {
      const text = checkMatch[2].replace(/\*\*/g, '').trim();
      checklistItems.push({ checked: checkMatch[1].toLowerCase() === 'x', text });
      current.items.push(`[${checkMatch[1].toLowerCase() === 'x' ? 'Done' : 'Open'}] ${text}`);
      continue;
    }

    const bulletMatch = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      current.items.push(formatCellDatesSa(bulletMatch[1].replace(/\*\*/g, '').trim()));
      continue;
    }

    if (!line.startsWith('|')) {
      current.items.push(formatCellDatesSa(line.replace(/\*\*/g, '').trim()));
    }
  }

  if (current.items.length > 0) {
    sections.push(current);
  }

  return { sections, checklistItems };
}

export function buildCsvBuffer(input: ExportPayloadInput): Buffer {
  const rows: string[][] = [];

  if (input.tasks && input.tasks.length > 0 && (input.sourceType === 'tracker' || input.sourceType === 'handoff')) {
    rows.push(['Task', 'Status', 'Responsible Person', 'Due Date (DD/MM/YYYY)', 'Completed Date (DD/MM/YYYY)']);
    for (const t of input.tasks) {
      rows.push([
        t.title,
        t.status === 'done' ? 'Completed' : t.status === 'in_progress' ? 'In Progress' : 'Open',
        t.owner_label || 'Unassigned',
        t.due_date ? formatSaDate(t.due_date) : '',
        t.completed_at ? formatSaDate(t.completed_at) : '',
      ]);
    }
  } else {
    const tables = extractMarkdownTables(input.markdownContent);
    if (tables.length > 0) {
      const primary = tables[0];
      rows.push(primary.headers);
      for (const r of primary.rows) {
        rows.push(r);
      }
      if (tables.length > 1) {
        for (let idx = 1; idx < tables.length; idx++) {
          rows.push([]);
          rows.push(tables[idx].headers);
          for (const r of tables[idx].rows) rows.push(r);
        }
      }
    } else {
      const { sections } = extractStructuredSections(input.markdownContent);
      rows.push(['Section', 'Details', 'Knowledge Mode', 'Date (DD/MM/YYYY)']);
      const saDate = formatSaDate(input.createdAt || new Date().toISOString());
      const modeLabel = input.knowledgeMode === 'live_data' ? 'Live Data' : 'Baseline Knowledge';
      for (const sec of sections) {
        for (const item of sec.items) {
          rows.push([sec.heading, item, modeLabel, saDate]);
        }
      }
      if (rows.length === 1) {
        rows.push([input.title || 'Response', formatCellDatesSa(input.markdownContent), modeLabel, saDate]);
      }
    }
  }

  const csvBody = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  // UTF-8 BOM ensures Excel opens ZAR currency & SA languages cleanly
  return Buffer.from(`\uFEFF${csvBody}`, 'utf8');
}

export function buildJsonBuffer(input: ExportPayloadInput): Buffer {
  const now = new Date().toISOString();
  const tables = extractMarkdownTables(input.markdownContent);
  const { sections, checklistItems } = extractStructuredSections(input.markdownContent);

  const payload = {
    schemaVersion: 'zapp-export/v1',
    exportedAt: now,
    exportedAtSa: formatSaDate(now),
    generator: {
      product: 'Zapp AI',
      vendor: 'Musa Connect Yield (MCY)',
    },
    sourceType: input.sourceType,
    context: {
      title: input.title,
      conversationTitle: input.conversationTitle || null,
      projectTitle: input.projectTitle || null,
      knowledgeMode: input.knowledgeMode || 'baseline_knowledge',
      createdAtSa: formatSaDate(input.createdAt || now),
    },
    content: {
      markdown: input.markdownContent,
      sections,
      tables,
      checklistItems,
    },
    citations: (input.citations || []).map((c) => ({
      sourceName: c.sourceName || c.title,
      url: c.url,
      accessedAtSa: c.accessedAt ? formatSaDate(c.accessedAt) : null,
      isOfficialSa: Boolean(c.isOfficialSa),
    })),
    complianceReminders: input.complianceReminders || [],
    tasks: input.tasks || [],
    handoff: input.handoff || null,
  };

  return Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
}

export function buildPdfBuffer(input: ExportPayloadInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 48, bottom: 52, left: 48, right: 48 },
        bufferPages: true,
        info: {
          Title: input.title || 'Zapp AI Export',
          Author: 'Zapp AI by Musa Connect Yield (MCY)',
          Subject: 'Zapp AI Workspace Document',
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const saDate = formatSaDate(input.createdAt || new Date().toISOString());
      const modeLabel = input.knowledgeMode === 'live_data' ? 'Live Data' : 'Baseline Knowledge';

      // MCY / Zapp AI Header Band
      doc
        .rect(doc.page.margins.left, doc.y, pageWidth, 4)
        .fill('#2563EB');
      doc.moveDown(0.5);

      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor('#2563EB')
        .text('MUSA CONNECT YIELD (MCY)  |  ZAPP AI', { characterSpacing: 0.6 });

      doc.moveDown(0.25);
      doc
        .font('Helvetica-Bold')
        .fontSize(17)
        .fillColor('#0F172A')
        .text(input.title || 'Zapp AI Document');

      doc.moveDown(0.25);
      const metaBits = [
        `Generated: ${saDate}`,
        `Mode: ${modeLabel}`,
        input.projectTitle ? `Project: ${input.projectTitle}` : '',
        input.conversationTitle ? `Thread: ${input.conversationTitle}` : '',
      ]
        .filter(Boolean)
        .join('   ·   ');

      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#475569')
        .text(metaBits);

      doc.moveDown(0.5);
      doc
        .moveTo(doc.page.margins.left, doc.y)
        .lineTo(doc.page.margins.left + pageWidth, doc.y)
        .lineWidth(0.75)
        .strokeColor('#CBD5E1')
        .stroke();
      doc.moveDown(0.75);

      const ensureSpace = (needed = 40) => {
        if (doc.y + needed > doc.page.height - doc.page.margins.bottom) {
          doc.addPage();
        }
      };

      // Render Markdown Content cleanly
      const lines = sanitizeVisualBlocksForExport(input.markdownContent || '').split(/\r?\n/);
      let i = 0;
      while (i < lines.length) {
        const raw = lines[i];
        const line = raw.trim();

        if (!line) {
          doc.moveDown(0.35);
          i += 1;
          continue;
        }

        // Detect markdown table block
        const nextLine = lines[i + 1]?.trim() || '';
        if (
          line.includes('|') &&
          /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(nextLine)
        ) {
          const splitCells = (l: string) =>
            l
              .replace(/^\|/, '')
              .replace(/\|$/, '')
              .split('|')
              .map((c) => formatCellDatesSa(c.replace(/\*\*/g, '').trim()));
          const headers = splitCells(line);
          const tableRows: string[][] = [];
          i += 2;
          while (i < lines.length) {
            const rl = lines[i]?.trim() || '';
            if (!rl || !rl.includes('|')) break;
            const cells = splitCells(rl);
            while (cells.length < headers.length) cells.push('');
            tableRows.push(cells.slice(0, headers.length));
            i += 1;
          }

          const colWidth = pageWidth / Math.max(1, headers.length);
          ensureSpace(48);

          // Table header
          const headerY = doc.y;
          doc.rect(doc.page.margins.left, headerY, pageWidth, 22).fill('#F1F5F9');
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0F172A');
          headers.forEach((h, cIdx) => {
            doc.text(h, doc.page.margins.left + cIdx * colWidth + 5, headerY + 6, {
              width: colWidth - 10,
              ellipsis: true,
              lineBreak: false,
            });
          });
          doc.y = headerY + 24;

          // Table rows
          doc.font('Helvetica').fontSize(8.5).fillColor('#1E293B');
          tableRows.forEach((row, rIdx) => {
            ensureSpace(22);
            const rowY = doc.y;
            if (rIdx % 2 === 1) {
              doc.rect(doc.page.margins.left, rowY, pageWidth, 20).fill('#F8FAFC');
            }
            doc.fillColor('#1E293B');
            row.forEach((cell, cIdx) => {
              doc.text(cell, doc.page.margins.left + cIdx * colWidth + 5, rowY + 5, {
                width: colWidth - 10,
                ellipsis: true,
                lineBreak: false,
              });
            });
            doc.y = rowY + 20;
          });
          doc.moveDown(0.5);
          continue;
        }

        // Skip fenced code delimiters visually
        if (line.startsWith('```')) {
          i += 1;
          continue;
        }

        const h1 = line.match(/^#\s+(.+)$/);
        const h2 = line.match(/^##\s+(.+)$/);
        const h3 = line.match(/^###+\s+(.+)$/);
        if (h1 || h2 || h3) {
          ensureSpace(32);
          const text = (h1?.[1] || h2?.[1] || h3?.[1] || '').replace(/[*_`]/g, '');
          doc
            .font('Helvetica-Bold')
            .fontSize(h1 ? 13.5 : h2 ? 11.5 : 10.5)
            .fillColor('#0F172A')
            .text(formatCellDatesSa(text));
          doc.moveDown(0.25);
          i += 1;
          continue;
        }

        const bullet = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
        if (bullet) {
          ensureSpace(20);
          const clean = formatCellDatesSa(bullet[1].replace(/\*\*/g, '').replace(/`/g, ''));
          doc
            .font('Helvetica')
            .fontSize(10)
            .fillColor('#1E293B')
            .text(`•  ${clean}`, doc.page.margins.left + 8, doc.y, {
              width: pageWidth - 8,
              lineGap: 2,
            });
          doc.moveDown(0.15);
          i += 1;
          continue;
        }

        ensureSpace(20);
        const cleanText = formatCellDatesSa(line.replace(/\*\*/g, '').replace(/`/g, ''));
        doc
          .font('Helvetica')
          .fontSize(10)
          .fillColor('#1E293B')
          .text(cleanText, {
            width: pageWidth,
            lineGap: 2.5,
          });
        doc.moveDown(0.2);
        i += 1;
      }

      // Append Tracker Tasks if exporting tracker/handoff without full list
      if (input.tasks && input.tasks.length > 0 && input.sourceType === 'tracker') {
        ensureSpace(60);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').fontSize(11).fillColor('#0F172A').text(`Project Checklist (${input.tasks.length})`);
        doc.moveDown(0.3);
        for (const t of input.tasks) {
          ensureSpace(22);
          const statusTxt = t.status === 'done' ? '[DONE]' : t.status === 'in_progress' ? '[IN PROGRESS]' : '[OPEN]';
          const meta = [
            t.owner_label ? `Owner: ${t.owner_label}` : '',
            t.due_date ? `Due: ${formatSaDate(t.due_date)}` : '',
          ]
            .filter(Boolean)
            .join(' · ');
          doc
            .font('Helvetica')
            .fontSize(9.5)
            .fillColor('#1E293B')
            .text(`${statusTxt}  ${t.title}${meta ? `  (${meta})` : ''}`);
          doc.moveDown(0.15);
        }
      }

      // Append Citations section if present
      if (input.citations && input.citations.length > 0) {
        ensureSpace(60);
        doc.moveDown(0.6);
        doc.font('Helvetica-Bold').fontSize(11).fillColor('#0F172A').text('Verified Web Sources');
        doc.moveDown(0.25);
        for (const cite of input.citations) {
          ensureSpace(24);
          const acc = cite.accessedAt ? ` · Accessed ${formatSaDate(cite.accessedAt)}` : '';
          doc
            .font('Helvetica-Bold')
            .fontSize(9)
            .fillColor('#1E293B')
            .text(`${cite.sourceName || cite.title}${acc}`);
          doc
            .font('Helvetica')
            .fontSize(8.5)
            .fillColor('#2563EB')
            .text(cite.url, { link: cite.url });
          doc.moveDown(0.2);
        }
      }

      // Append Compliance Reminders if present
      if (input.complianceReminders && input.complianceReminders.length > 0) {
        ensureSpace(70);
        doc.moveDown(0.6);
        doc.font('Helvetica-Bold').fontSize(11).fillColor('#92400E').text('South African Compliance Reminders');
        doc.moveDown(0.25);
        for (const rem of input.complianceReminders) {
          ensureSpace(36);
          doc
            .font('Helvetica-Bold')
            .fontSize(9)
            .fillColor('#0F172A')
            .text(`${rem.title} (${rem.statute}) — ${rem.institutionName}`);
          doc.font('Helvetica').fontSize(8.5).fillColor('#334155').text(rem.actionSummary);
          doc.moveDown(0.2);
        }
        doc
          .font('Helvetica-Oblique')
          .fontSize(8)
          .fillColor('#64748B')
          .text(input.complianceReminders[0].disclaimer);
      }

      // Footer across all buffered pages
      const range = doc.bufferedPageRange();
      for (let p = 0; p < range.count; p++) {
        doc.switchToPage(range.start + p);
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor('#64748B')
          .text(
            `Musa Connect Yield (MCY) · Zapp AI · ${saDate} · Page ${p + 1} of ${range.count}`,
            doc.page.margins.left,
            doc.page.height - 34,
            { width: pageWidth, align: 'center' }
          );
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export async function generateExportArtifact(input: ExportPayloadInput): Promise<{
  buffer: Buffer;
  contentType: string;
  extension: string;
}> {
  if (input.format === 'csv') {
    return {
      buffer: buildCsvBuffer(input),
      contentType: 'text/csv; charset=utf-8',
      extension: 'csv',
    };
  }
  if (input.format === 'json') {
    return {
      buffer: buildJsonBuffer(input),
      contentType: 'application/json; charset=utf-8',
      extension: 'json',
    };
  }
  if (input.format === 'pdf') {
    return {
      buffer: await buildPdfBuffer(input),
      contentType: 'application/pdf',
      extension: 'pdf',
    };
  }
  throw new Error('Unsupported export format. Supported formats: CSV, PDF, JSON.');
}
