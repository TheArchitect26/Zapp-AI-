import crypto from 'crypto';
import { db, withSqliteBusyRetry } from './db.ts';
import type { ProjectTask, SessionHandoffSummary, TaskStatus, TrackerCommandResult } from './types.ts';

export function formatSaDate(isoOrDate?: string | null): string {
  if (!isoOrDate) return '';
  const trimmed = isoOrDate.trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    return `${dateOnlyMatch[3]}/${dateOnlyMatch[2]}/${dateOnlyMatch[1]}`;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-ZA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

export function normalizeDueDate(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();

  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
      return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    }
    return null;
  }

  const saMatch = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (saMatch) {
    const d = Number(saMatch[1]);
    const m = Number(saMatch[2]);
    const y = Number(saMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  return null;
}

/**
 * POPIA data minimisation: store only a brief first name or role label (no emails, ID numbers, or phone numbers).
 */
export function sanitizeOwnerLabel(raw?: string | null): string | null {
  if (!raw) return null;
  let cleaned = raw
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '')
    .replace(/\b\d{13}\b/g, '')
    .replace(/(?:\+27|0)\s*\d{2}[\s-]?\d{3}[\s-]?\d{4}/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  cleaned = cleaned.replace(/^[,.\-:@]+|[,.\-:]+$/g, '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 60);
}

export function listTasks(params: {
  userId: string;
  projectId?: string | null;
  conversationId?: string | null;
  status?: TaskStatus | 'all';
}): ProjectTask[] {
  const { userId, projectId, conversationId, status } = params;
  const whereParts = ['user_id = ?'];
  const values: Array<string | number> = [userId];

  if (projectId && conversationId) {
    whereParts.push('(project_id = ? OR conversation_id = ?)');
    values.push(projectId, conversationId);
  } else if (projectId) {
    whereParts.push('project_id = ?');
    values.push(projectId);
  } else if (conversationId) {
    whereParts.push('conversation_id = ?');
    values.push(conversationId);
  }

  if (status && status !== 'all') {
    whereParts.push('status = ?');
    values.push(status);
  }

  const sql = `
    SELECT * FROM project_tasks
    WHERE ${whereParts.join(' AND ')}
    ORDER BY
      CASE WHEN status = 'done' THEN 1 ELSE 0 END ASC,
      sort_order ASC,
      created_at ASC
    LIMIT 200
  `;

  return db.prepare(sql).all(...values) as ProjectTask[];
}

export function createTask(params: {
  userId: string;
  projectId?: string | null;
  conversationId?: string | null;
  title: string;
  ownerLabel?: string | null;
  dueDate?: string | null;
  status?: TaskStatus;
}): ProjectTask {
  const title = String(params.title || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (title.length < 2) {
    throw new Error('Task title must be at least 2 characters.');
  }

  let validProjectId: string | null = null;
  if (params.projectId) {
    const p = db.prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ?`).get(params.projectId, params.userId);
    if (!p) throw new Error('Invalid project reference.');
    validProjectId = params.projectId;
  }

  let validConversationId: string | null = null;
  if (params.conversationId) {
    const c = db
      .prepare(`SELECT id, project_id FROM conversations WHERE id = ? AND user_id = ?`)
      .get(params.conversationId, params.userId) as { id: string; project_id: string | null } | undefined;
    if (!c) throw new Error('Invalid conversation reference.');
    validConversationId = c.id;
    if (!validProjectId && c.project_id) {
      validProjectId = c.project_id;
    }
  }

  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM project_tasks WHERE user_id = ?`)
    .get(params.userId) as { m: number };

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const status: TaskStatus = params.status === 'in_progress' || params.status === 'done' ? params.status : 'open';
  const completedAt = status === 'done' ? now : null;
  const owner = sanitizeOwnerLabel(params.ownerLabel);
  const due = normalizeDueDate(params.dueDate);

  db.prepare(`
    INSERT INTO project_tasks (
      id, user_id, project_id, conversation_id, title, status,
      owner_label, due_date, sort_order, completed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.userId,
    validProjectId,
    validConversationId,
    title,
    status,
    owner,
    due,
    maxRow.m + 1,
    completedAt,
    now,
    now
  );

  return db.prepare(`SELECT * FROM project_tasks WHERE id = ? AND user_id = ?`).get(id, params.userId) as ProjectTask;
}

export function updateTask(
  userId: string,
  taskId: string,
  patch: {
    title?: string;
    status?: TaskStatus;
    owner_label?: string | null;
    due_date?: string | null;
    sort_order?: number;
  }
): ProjectTask {
  const existing = db
    .prepare(`SELECT * FROM project_tasks WHERE id = ? AND user_id = ?`)
    .get(taskId, userId) as ProjectTask | undefined;
  if (!existing) {
    throw new Error('Task not found.');
  }

  const nextTitle =
    patch.title !== undefined ? String(patch.title).replace(/\s+/g, ' ').trim().slice(0, 240) : existing.title;
  if (nextTitle.length < 2) {
    throw new Error('Task title must be at least 2 characters.');
  }

  const nextStatus: TaskStatus =
    patch.status && ['open', 'in_progress', 'done'].includes(patch.status) ? patch.status : existing.status;

  const nextOwner = patch.owner_label !== undefined ? sanitizeOwnerLabel(patch.owner_label) : existing.owner_label;
  const nextDue =
    patch.due_date !== undefined ? (patch.due_date ? normalizeDueDate(patch.due_date) : null) : existing.due_date;
  const nextSort =
    patch.sort_order !== undefined && Number.isFinite(Number(patch.sort_order))
      ? Math.max(0, Math.floor(Number(patch.sort_order)))
      : existing.sort_order;

  const now = new Date().toISOString();
  const nextCompletedAt =
    nextStatus === 'done'
      ? existing.completed_at || now
      : null;

  db.prepare(`
    UPDATE project_tasks
    SET title = ?, status = ?, owner_label = ?, due_date = ?, sort_order = ?, completed_at = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(nextTitle, nextStatus, nextOwner, nextDue, nextSort, nextCompletedAt, now, taskId, userId);

  return db.prepare(`SELECT * FROM project_tasks WHERE id = ? AND user_id = ?`).get(taskId, userId) as ProjectTask;
}

export function reorderTasks(userId: string, orderedIds: string[]): void {
  const cleanIds = orderedIds.filter((id) => typeof id === 'string' && id.trim().length > 0).slice(0, 200);
  if (cleanIds.length === 0) return;

  const now = new Date().toISOString();
  const stmt = db.prepare(`UPDATE project_tasks SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?`);
  const tx = db.transaction((ids: string[]) => {
    ids.forEach((id, index) => {
      stmt.run(index, now, id, userId);
    });
  });
  withSqliteBusyRetry(() => tx.immediate(cleanIds));
}

export function deleteTask(userId: string, taskId: string): boolean {
  const res = db.prepare(`DELETE FROM project_tasks WHERE id = ? AND user_id = ?`).run(taskId, userId);
  return res.changes > 0;
}

export function buildHandoffSummary(params: {
  userId: string;
  projectId?: string | null;
  conversationId?: string | null;
  title?: string;
}): SessionHandoffSummary {
  const tasks = listTasks({
    userId: params.userId,
    projectId: params.projectId,
    conversationId: params.conversationId,
  });

  const completed = tasks.filter((t) => t.status === 'done');
  const outstanding = tasks.filter((t) => t.status !== 'done');

  const ownerMap = new Map<string, { openCount: number; doneCount: number }>();
  for (const t of tasks) {
    const owner = t.owner_label?.trim() || 'Unassigned';
    const current = ownerMap.get(owner) || { openCount: 0, doneCount: 0 };
    if (t.status === 'done') current.doneCount += 1;
    else current.openCount += 1;
    ownerMap.set(owner, current);
  }

  const responsiblePeople = Array.from(ownerMap.entries()).map(([owner, counts]) => ({
    owner,
    ...counts,
  }));

  const nextSteps: string[] = outstanding.slice(0, 5).map((t) => {
    const ownerStr = t.owner_label ? ` (${t.owner_label})` : '';
    const dueStr = t.due_date ? ` — due ${formatSaDate(t.due_date)}` : '';
    return `${t.title}${ownerStr}${dueStr}`;
  });
  if (nextSteps.length === 0 && tasks.length > 0) {
    nextSteps.push('All tracked tasks are completed. Confirm final deliverables and close out or archive this checklist.');
  } else if (nextSteps.length === 0) {
    nextSteps.push('No checklist tasks recorded yet. Add action items in chat ("add task: ...") or in the Tracker panel.');
  }

  const generatedAt = new Date().toISOString();
  const generatedAtSa = formatSaDate(generatedAt);
  const title = params.title?.trim() || 'Project Session Handoff Summary';

  const completedLines =
    completed.length > 0
      ? completed.map((t) => `- [x] ${t.title}${t.owner_label ? ` — Owner: ${t.owner_label}` : ''}`).join('\n')
      : '- None completed in this session yet.';

  const outstandingLines =
    outstanding.length > 0
      ? outstanding
          .map(
            (t) =>
              `- [ ] ${t.title}${t.owner_label ? ` — Owner: ${t.owner_label}` : ''}${
                t.due_date ? ` (Due: ${formatSaDate(t.due_date)})` : ''
              }`
          )
          .join('\n')
      : '- No outstanding tasks.';

  const peopleLines =
    responsiblePeople.length > 0
      ? responsiblePeople
          .map((p) => `- **${p.owner}**: ${p.openCount} open, ${p.doneCount} completed`)
          .join('\n')
      : '- No owners assigned yet.';

  const nextStepLines = nextSteps.map((s, idx) => `${idx + 1}. ${s}`).join('\n');

  const markdownSummary = [
    `## ${title}`,
    `**Generated:** ${generatedAtSa}`,
    '',
    `### Completed (${completed.length})`,
    completedLines,
    '',
    `### Outstanding (${outstanding.length})`,
    outstandingLines,
    '',
    `### Responsible Persons`,
    peopleLines,
    '',
    `### Recommended Next Steps`,
    nextStepLines,
  ].join('\n');

  return {
    title,
    generatedAt,
    generatedAtSa,
    completed,
    outstanding,
    nextSteps,
    responsiblePeople,
    markdownSummary,
  };
}

function parseAddTaskSegment(rawSegment: string): {
  title: string;
  ownerLabel: string | null;
  dueDate: string | null;
} {
  let working = rawSegment.trim();
  let ownerLabel: string | null = null;
  let dueDate: string | null = null;

  // Extract due date: "due 15/05/2026", "by 2026-05-15", "due: 20/06/2026"
  const dueRegex = /\b(?:due|by)\s*:?\s*(\d{1,2}[\/-]\d{1,2}[\/-]\d{4}|\d{4}-\d{2}-\d{2})\b/i;
  const dueMatch = working.match(dueRegex);
  if (dueMatch) {
    dueDate = normalizeDueDate(dueMatch[1]);
    working = working.replace(dueMatch[0], ' ').trim();
  }

  // Extract owner: "owner Thabo", "assign to Lerato", "assigned to Sipho", "@Thabo"
  const ownerRegex = /\b(?:owner|assign(?:ed)?\s+to|responsible)\s*:?\s*([A-Za-z][A-Za-z0-9 .'-]{1,40}?)(?=\s*(?:[,;|]|$|\b(?:due|by)\b))|\B@([A-Za-z][A-Za-z0-9._'-]{1,30})/i;
  const ownerMatch = working.match(ownerRegex);
  if (ownerMatch) {
    ownerLabel = sanitizeOwnerLabel(ownerMatch[1] || ownerMatch[2] || '');
    working = working.replace(ownerMatch[0], ' ').trim();
  }

  const cleanTitle = working
    .replace(/\s*[-–—|,;:]+\s*$/, '')
    .replace(/^\s*[-–—|,;:]+\s*/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    title: cleanTitle,
    ownerLabel,
    dueDate,
  };
}

export function tryProcessTrackerCommand(params: {
  userId: string;
  projectId?: string | null;
  conversationId?: string | null;
  message: string;
  scopeTitle?: string;
}): TrackerCommandResult {
  const trimmed = params.message.trim();
  if (!trimmed) {
    return { executed: false, action: null, summary: '', affectedTasks: [], tasksSnapshot: [] };
  }

  // 1. Add task command (strict prefix or single-line command)
  const addMatch = trimmed.match(/^(?:please\s+)?(?:add|create|new)\s+(?:a\s+)?task\s*(?::|-|\s)\s*(.+)$/i);
  if (addMatch && addMatch[1]) {
    const rawBody = addMatch[1].trim();
    const parsed = parseAddTaskSegment(rawBody);
    if (parsed.title.length >= 2) {
      const created = createTask({
        userId: params.userId,
        projectId: params.projectId,
        conversationId: params.conversationId,
        title: parsed.title,
        ownerLabel: parsed.ownerLabel,
        dueDate: parsed.dueDate,
      });
      const snapshot = listTasks({
        userId: params.userId,
        projectId: params.projectId,
        conversationId: params.conversationId,
      });
      const details = [
        created.owner_label ? `Owner: ${created.owner_label}` : '',
        created.due_date ? `Due: ${formatSaDate(created.due_date)}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      return {
        executed: true,
        action: 'added',
        summary: `Added task "${created.title}"${details ? ` (${details})` : ''}.`,
        affectedTasks: [created],
        tasksSnapshot: snapshot,
      };
    }
  }

  // 2. Mark task done command
  const doneMatch =
    trimmed.match(/^(?:please\s+)?mark\s+(?:task\s+)?(.+?)\s+(?:as\s+)?done$/i) ||
    trimmed.match(/^(?:please\s+)?(?:mark\s+done|complete(?:\s+task)?)\s*(?::|-|\s)\s*(.+)$/i);
  if (doneMatch && doneMatch[1]) {
    const target = doneMatch[1].replace(/^["']|["']$/g, '').trim();
    const currentTasks = listTasks({
      userId: params.userId,
      projectId: params.projectId,
      conversationId: params.conversationId,
    });
    const openTasks = currentTasks.filter((t) => t.status !== 'done');

    let matchedTask: ProjectTask | undefined;
    const indexMatch = target.match(/^#?(\d+)$/);
    if (indexMatch) {
      const idx = Number(indexMatch[1]) - 1;
      matchedTask = openTasks[idx] || currentTasks[idx];
    } else {
      const needle = target.toLowerCase();
      matchedTask =
        openTasks.find((t) => t.title.toLowerCase() === needle) ||
        openTasks.find((t) => t.title.toLowerCase().includes(needle)) ||
        openTasks.find((t) => needle.includes(t.title.toLowerCase()));
    }

    if (matchedTask) {
      const updated = updateTask(params.userId, matchedTask.id, { status: 'done' });
      const snapshot = listTasks({
        userId: params.userId,
        projectId: params.projectId,
        conversationId: params.conversationId,
      });
      return {
        executed: true,
        action: 'completed',
        summary: `Marked task "${updated.title}" as done.`,
        affectedTasks: [updated],
        tasksSnapshot: snapshot,
      };
    }
  }

  // 3. What's outstanding / checklist query
  if (
    /\b(?:what(?:'s|\s+is)\s+outstanding|outstanding\s+tasks|show\s+(?:my\s+)?(?:tasks|checklist)|list\s+tasks)\b/i.test(
      trimmed
    )
  ) {
    const snapshot = listTasks({
      userId: params.userId,
      projectId: params.projectId,
      conversationId: params.conversationId,
    });
    const open = snapshot.filter((t) => t.status !== 'done');
    const done = snapshot.filter((t) => t.status === 'done');
    return {
      executed: true,
      action: 'listed',
      summary: `Checklist status: ${open.length} outstanding, ${done.length} completed.`,
      affectedTasks: open,
      tasksSnapshot: snapshot,
    };
  }

  // 4. End-of-session handoff summary command
  if (
    /\b(?:end[- ]of[- ]session\s+handoff|session\s+handoff|handoff\s+summary|generate\s+handoff)\b/i.test(trimmed)
  ) {
    const handoff = buildHandoffSummary({
      userId: params.userId,
      projectId: params.projectId,
      conversationId: params.conversationId,
      title: params.scopeTitle,
    });
    const snapshot = listTasks({
      userId: params.userId,
      projectId: params.projectId,
      conversationId: params.conversationId,
    });
    return {
      executed: true,
      action: 'handoff',
      summary: `Generated end-of-session handoff (${handoff.completed.length} completed, ${handoff.outstanding.length} outstanding).`,
      affectedTasks: snapshot,
      tasksSnapshot: snapshot,
      handoff,
    };
  }

  return { executed: false, action: null, summary: '', affectedTasks: [], tasksSnapshot: [] };
}

export function buildTrackerPromptBlock(params: {
  tasks: ProjectTask[];
  commandResult?: TrackerCommandResult;
}): string {
  const { tasks, commandResult } = params;
  if (!commandResult?.executed && tasks.length === 0) return '';

  const lines: string[] = ['\n--- PROJECT TRACKER CHECKLIST STATE (POPIA-MINIMISED) ---'];
  if (commandResult?.executed) {
    lines.push(`Tracker Action Executed: ${commandResult.summary}`);
    if (commandResult.handoff) {
      lines.push(
        `Use and refine this verified handoff summary data in your response (Completed / Outstanding / Responsible Persons / Next Steps):\n${commandResult.handoff.markdownSummary}`
      );
    }
  }

  if (tasks.length > 0) {
    lines.push('Current Tasks:');
    tasks.slice(0, 30).forEach((t, i) => {
      const box = t.status === 'done' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]';
      const owner = t.owner_label ? ` | Owner: ${t.owner_label}` : '';
      const due = t.due_date ? ` | Due: ${formatSaDate(t.due_date)}` : '';
      lines.push(`${i + 1}. ${box} ${t.title}${owner}${due}`);
    });
  } else {
    lines.push('Current Tasks: None recorded yet.');
  }

  lines.push('--- END PROJECT TRACKER STATE ---');
  return lines.join('\n');
}
