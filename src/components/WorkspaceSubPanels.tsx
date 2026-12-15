import {
  Archive,
  Check,
  Download,
  Eye,
  FilePlus2,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../lib/api';
import type {
  MasterWorkspaceItem,
  WorkspaceActivityItem,
  WorkspaceArtifactItem,
  WorkspaceDetailSnapshot,
  WorkspaceFileItem,
  WorkspaceKnowledgeItem,
  WorkspaceUsageSummaryData,
} from '../types';

interface SharedPanelProps {
  workspace: MasterWorkspaceItem;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}

export function WorkspaceFilesArtifactsPanel({
  workspace,
  files,
  artifacts,
  onRefresh,
  onError,
  onNotice,
}: SharedPanelProps & {
  files: WorkspaceFileItem[];
  artifacts: WorkspaceArtifactItem[];
}) {
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewText, setPreviewText] = useState('');

  const [showNewArtifact, setShowNewArtifact] = useState(false);
  const [artName, setArtName] = useState('');
  const [artType, setArtType] = useState<'report' | 'summary' | 'csv' | 'json' | 'pdf' | 'code'>('report');
  const [artContent, setArtContent] = useState('');

  const readOnly = workspace.status !== 'active';

  const handleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || readOnly) return;
    setUploading(true);
    try {
      const res = await api.uploadWorkspaceFile(workspace.id, file, 'reference');
      onNotice(`Uploaded "${res.file.filename}" (v${res.file.versionNumber}).`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handlePreviewFile = async (f: WorkspaceFileItem) => {
    try {
      const res = await api.previewWorkspaceFile(workspace.id, f.id);
      setPreviewTitle(`${res.file.filename} (v${res.file.versionNumber}) · ${res.versions.length} version(s)`);
      setPreviewText(res.extractedText || 'Binary document (download to inspect full contents).');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Preview unavailable.');
    }
  };

  const handlePreviewArtifact = async (a: WorkspaceArtifactItem) => {
    try {
      const res = await api.previewWorkspaceArtifact(workspace.id, a.id);
      setPreviewTitle(`${res.filename} · ${res.mimeType}`);
      setPreviewText(res.previewText || 'Binary artifact (download to inspect).');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Preview unavailable.');
    }
  };

  const handleCreateArtifact = async (e: FormEvent) => {
    e.preventDefault();
    if (!artName.trim() || !artContent.trim()) return;
    try {
      await api.createWorkspaceArtifact(workspace.id, {
        name: artName.trim(),
        artifactType: artType,
        content: artContent,
      });
      setArtName('');
      setArtContent('');
      setShowNewArtifact(false);
      onNotice('Deliverable saved to workspace.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to create deliverable.');
    }
  };

  const filteredFiles = files.filter((f) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return f.filename.toLowerCase().includes(q) || f.summary.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search files & summaries..."
          className="min-h-[44px] w-full sm:w-72 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3.5 text-[14px] text-[var(--zapp-text-primary)] focus:border-[#1F6FFF] focus:outline-none"
        />
        <div className="flex items-center gap-2">
          <label
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[#1F6FFF] hover:bg-[#145ce0] px-4 py-2 text-[13px] font-medium text-white cursor-pointer ${
              readOnly || uploading ? 'opacity-50 pointer-events-none' : ''
            }`}
          >
            <Upload className="h-4 w-4" />
            <span>{uploading ? 'Uploading...' : 'Upload File'}</span>
            <input type="file" onChange={handleUpload} className="hidden" />
          </label>
          <button
            type="button"
            disabled={readOnly}
            onClick={() => setShowNewArtifact((v) => !v)}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--zapp-text-primary)] disabled:opacity-50"
          >
            <FilePlus2 className="h-4 w-4" />
            Create Deliverable
          </button>
        </div>
      </div>

      {showNewArtifact && (
        <form
          onSubmit={handleCreateArtifact}
          className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              value={artName}
              onChange={(e) => setArtName(e.target.value)}
              placeholder="Deliverable name..."
              required
              className="sm:col-span-2 min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[14px]"
            />
            <select
              value={artType}
              onChange={(e) => setArtType(e.target.value as typeof artType)}
              className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
            >
              <option value="report">Markdown Report (.md)</option>
              <option value="pdf">Formatted PDF (.pdf)</option>
              <option value="csv">CSV Dataset (.csv)</option>
              <option value="json">Structured JSON (.json)</option>
              <option value="summary">Executive Summary (.md)</option>
              <option value="code">Code Snippet (.txt)</option>
            </select>
          </div>
          <textarea
            value={artContent}
            onChange={(e) => setArtContent(e.target.value)}
            rows={4}
            placeholder="Deliverable content..."
            required
            className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[13px]"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowNewArtifact(false)} className="px-3 py-1.5 text-[13px] text-[var(--zapp-text-secondary)]">
              Cancel
            </button>
            <button type="submit" className="min-h-[40px] rounded-lg bg-[#1F6FFF] px-4 py-1.5 text-[13px] font-medium text-white">
              Save Deliverable
            </button>
          </div>
        </form>
      )}

      {/* Uploaded Files */}
      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--zapp-border)] flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
            Workspace Reference Files ({filteredFiles.length})
          </h3>
        </div>
        {filteredFiles.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[var(--zapp-text-secondary)]">
            No reference files uploaded yet. Supported: PDF, DOCX, TXT, CSV, MD, JSON, PNG, JPG, WEBP.
          </p>
        ) : (
          <div className="divide-y divide-[var(--zapp-border)]">
            {filteredFiles.map((f) => (
              <div key={f.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[var(--zapp-text-primary)] truncate">
                    {f.filename} · v{f.versionNumber}
                  </p>
                  <p className="text-[12px] text-[var(--zapp-text-secondary)] font-mono tabular-nums">
                    {Math.max(1, Math.round(f.sizeBytes / 1024))} KB · {f.category} ·{' '}
                    {new Date(f.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handlePreviewFile(f)}
                    className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-[12px]"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      api
                        .downloadWorkspaceFile(workspace.id, f.id, f.filename)
                        .catch((err) => onError(err instanceof Error ? err.message : 'Download failed.'));
                    }}
                    className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteWorkspaceFile(workspace.id, f.id);
                        onNotice('File removed.');
                        await onRefresh();
                      }}
                      aria-label={`Delete ${f.filename}`}
                      className="min-h-[36px] inline-flex items-center justify-center rounded-lg px-2 text-rose-500 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Generated Deliverables */}
      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--zapp-border)]">
          <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
            Generated Deliverables &amp; Artifacts ({artifacts.length})
          </h3>
        </div>
        {artifacts.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[var(--zapp-text-secondary)]">
            Completed agent tasks and exported reports automatically save versioned artifacts here.
          </p>
        ) : (
          <div className="divide-y divide-[var(--zapp-border)]">
            {artifacts.map((a) => (
              <div key={a.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[var(--zapp-text-primary)] truncate">
                    {a.name}
                    {a.fileExt} · v{a.versionNumber}
                  </p>
                  <p className="text-[12px] text-[var(--zapp-text-secondary)] truncate">
                    {a.artifactType.toUpperCase()} · {a.sizeBytes} bytes · {a.summary}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handlePreviewArtifact(a)}
                    className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-[12px]"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      api
                        .downloadWorkspaceArtifact(workspace.id, a.id, `${a.name}${a.fileExt}`)
                        .catch((err) => onError(err instanceof Error ? err.message : 'Download failed.'));
                    }}
                    className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-[var(--zapp-border)] px-2.5 py-1 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteWorkspaceArtifact(workspace.id, a.id);
                        onNotice('Deliverable removed.');
                        await onRefresh();
                      }}
                      aria-label={`Delete ${a.name}`}
                      className="min-h-[36px] inline-flex items-center justify-center rounded-lg px-2 text-rose-500 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {previewText && (
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-[13px] font-semibold text-[var(--zapp-text-primary)]">{previewTitle}</h4>
            <button
              type="button"
              onClick={() => setPreviewText('')}
              className="text-[12px] text-[var(--zapp-text-secondary)] hover:text-[var(--zapp-text-primary)]"
            >
              Close preview
            </button>
          </div>
          <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] p-3 font-mono text-[12px] text-[var(--zapp-text-primary)] whitespace-pre-wrap">
            {previewText}
          </pre>
        </div>
      )}
    </div>
  );
}

export function WorkspaceKnowledgePanel({
  workspace,
  knowledge,
  onRefresh,
  onError,
  onNotice,
}: SharedPanelProps & {
  knowledge: WorkspaceKnowledgeItem[];
}) {
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [kind, setKind] = useState<WorkspaceKnowledgeItem['kind']>('note');
  const [saving, setSaving] = useState(false);

  const readOnly = workspace.status !== 'active';

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim() || readOnly) return;
    setSaving(true);
    try {
      await api.addWorkspaceKnowledge(workspace.id, {
        kind,
        title: title.trim(),
        content: content.trim(),
      });
      setTitle('');
      setContent('');
      onNotice('Knowledge entry saved and confirmed.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to add knowledge entry.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = knowledge.filter((k) => {
    if (kindFilter !== 'all' && k.kind !== kindFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return k.title.toLowerCase().includes(q) || k.content.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleAdd}
        className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
            Add Confirmed Workspace Knowledge
          </h3>
          <span className="text-[12px] text-[var(--zapp-text-secondary)]">
            AI outputs stay separate until confirmed
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={readOnly}
            placeholder="Title or decision..."
            required
            className="sm:col-span-2 min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[14px]"
          />
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as WorkspaceKnowledgeItem['kind'])}
            disabled={readOnly}
            className="min-h-[44px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
          >
            <option value="instruction">Instruction</option>
            <option value="decision">Key Decision</option>
            <option value="note">Project Note</option>
            <option value="summary">Summary</option>
          </select>
        </div>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          disabled={readOnly}
          rows={3}
          placeholder="Document facts, constraints, stakeholder guidance, or decisions..."
          required
          className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[13px]"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={readOnly || saving || title.trim().length < 2 || content.trim().length < 2}
            className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-[#1F6FFF] px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Save Knowledge
          </button>
        </div>
      </form>

      <div className="flex flex-wrap items-center gap-2.5">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter knowledge base..."
          className="min-h-[42px] flex-1 min-w-[200px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3.5 text-[13px]"
        />
        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
          className="min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] px-3 text-[13px]"
        >
          <option value="all">All kinds</option>
          <option value="instruction">Instructions</option>
          <option value="decision">Decisions</option>
          <option value="note">Notes</option>
          <option value="summary">Summaries</option>
          <option value="task_result">Task Results</option>
        </select>
      </div>

      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] divide-y divide-[var(--zapp-border)]">
        {filtered.length === 0 ? (
          <p className="p-6 text-[13px] text-[var(--zapp-text-secondary)]">No matching knowledge entries.</p>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="p-4 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h4 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">{item.title}</h4>
                  <p className="font-mono text-[11px] text-[var(--zapp-text-muted)]">
                    {item.kind.toUpperCase()} ·{' '}
                    {item.isConfirmed ? 'USER CONFIRMED TRUTH' : `${item.sourceType.toUpperCase()} (UNCONFIRMED)`} ·{' '}
                    {new Date(item.updatedAt).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {!item.isConfirmed && !readOnly && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateWorkspaceKnowledge(workspace.id, item.id, { isConfirmed: true });
                        onNotice('Promoted to confirmed workspace truth.');
                        await onRefresh();
                      }}
                      className="min-h-[34px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-[12px] font-medium text-white"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Confirm Truth
                    </button>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteWorkspaceKnowledge(workspace.id, item.id);
                        onNotice('Knowledge entry removed.');
                        await onRefresh();
                      }}
                      aria-label={`Delete ${item.title}`}
                      className="min-h-[34px] inline-flex items-center justify-center rounded-lg px-2 text-rose-500 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[13px] text-[var(--zapp-text-secondary)] whitespace-pre-wrap">{item.content}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function WorkspaceAgentsIntegrationsPanel({
  mode,
  workspace,
  data,
  onRefresh,
  onError,
  onNotice,
}: SharedPanelProps & {
  mode: 'agents' | 'integrations';
  data: WorkspaceDetailSnapshot['agentsAndIntegrations'];
}) {
  const [teamName, setTeamName] = useState('');
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const readOnly = workspace.status !== 'active';

  const activeAgentSet = new Set(workspace.allowedAgentIds);
  const activeToolSet = new Set(workspace.allowedToolIds);

  const toggleAgent = async (agentId: string) => {
    if (readOnly) return;
    const next = activeAgentSet.has(agentId)
      ? workspace.allowedAgentIds.filter((id) => id !== agentId)
      : [...workspace.allowedAgentIds, agentId];
    if (next.length === 0) {
      onError('At least one specialist agent must remain active in the workspace.');
      return;
    }
    try {
      await api.updateWorkspaceIntegrations(workspace.id, { allowedAgentIds: next });
      onNotice('Workspace agent roster updated.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update agents.');
    }
  };

  const toggleTool = async (toolId: string) => {
    if (readOnly) return;
    const base =
      workspace.allowedToolIds.length > 0
        ? workspace.allowedToolIds
        : data.tools.map((t) => t.id);
    const next = base.includes(toolId)
      ? base.filter((id) => id !== toolId)
      : [...base, toolId];
    try {
      await api.updateWorkspaceIntegrations(workspace.id, { allowedToolIds: next });
      onNotice('Workspace tool permission updated.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update tool permissions.');
    }
  };

  const handleSaveTeamConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!teamName.trim() || readOnly) return;
    try {
      await api.saveWorkspaceTeamConfig(workspace.id, {
        name: teamName.trim(),
        agentIds: workspace.allowedAgentIds,
        allowedToolIds: workspace.allowedToolIds,
        isReusableTemplate: true,
      });
      setTeamName('');
      onNotice('Reusable agent team template saved.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save team configuration.');
    }
  };

  if (mode === 'agents') {
    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--zapp-border)]">
            <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
              Workspace Specialist Agents
            </h3>
            <p className="text-[12px] text-[var(--zapp-text-secondary)]">
              Select which specialists participate when running tasks and Project Team goals.
            </p>
          </div>
          <div className="divide-y divide-[var(--zapp-border)]">
            {data.availableAgents.map((agent) => {
              const enabled = activeAgentSet.size === 0 || activeAgentSet.has(agent.id);
              return (
                <div key={agent.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-[var(--zapp-text-primary)]">
                      {agent.name} · <span className="font-normal text-[var(--zapp-text-secondary)]">{agent.role}</span>
                    </p>
                    <p className="text-[12px] text-[var(--zapp-text-secondary)]">{agent.description}</p>
                    <p className="font-mono text-[11px] text-[var(--zapp-text-muted)]">
                      Capabilities: {agent.capabilities.join(', ')}
                      {agent.preferredModelId ? ` · Preferred: ${agent.preferredModelId}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => void toggleAgent(agent.id)}
                    className={`min-h-[38px] shrink-0 rounded-lg px-3 py-1.5 text-[12px] font-medium border transition-colors ${
                      enabled
                        ? 'bg-[#1F6FFF] border-[#1F6FFF] text-white'
                        : 'border-[var(--zapp-border)] text-[var(--zapp-text-secondary)]'
                    }`}
                  >
                    {enabled ? 'Active' : 'Enable'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <form
          onSubmit={handleSaveTeamConfig}
          className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4 space-y-3"
        >
          <h4 className="text-[13px] font-semibold text-[var(--zapp-text-primary)]">
            Save Current Agent Team as Reusable Template
          </h4>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              disabled={readOnly}
              placeholder="Template name (e.g. SA Market Research Squad)..."
              className="flex-1 min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
            />
            <button
              type="submit"
              disabled={readOnly || teamName.trim().length < 2}
              className="min-h-[42px] rounded-xl bg-[#1F6FFF] px-4 text-[13px] font-medium text-white disabled:opacity-50"
            >
              Save Template
            </button>
          </div>
          {data.teamConfigs.length > 0 && (
            <div className="pt-2 space-y-1.5">
              {data.teamConfigs.map((tc) => (
                <div key={tc.id} className="flex items-center justify-between text-[12px] border border-[var(--zapp-border)] rounded-lg px-3 py-2">
                  <span>
                    {tc.name} · {tc.agentIds.length} agent(s) · {tc.allowedToolIds.length} tool(s)
                  </span>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={async () => {
                      await api.deleteWorkspaceTeamConfig(workspace.id, tc.id);
                      await onRefresh();
                    }}
                    className="text-rose-500 hover:underline"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--zapp-border)]">
          <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
            Connected Integrations (Unified Registry &amp; Vault)
          </h3>
          <p className="text-[12px] text-[var(--zapp-text-secondary)]">
            Live connection health and scopes shared with Zapp AI&apos;s Connections &amp; OAuth manager.
          </p>
        </div>
        <div className="divide-y divide-[var(--zapp-border)]">
          {data.connections.map((c) => (
            <div key={c.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-[var(--zapp-text-primary)]">
                  {c.name} · <span className="font-mono text-[11px]">{c.status}</span>
                </p>
                <p className="text-[12px] text-[var(--zapp-text-secondary)]">{c.description}</p>
                {c.accountLabel && (
                  <p className="font-mono text-[11px] text-[var(--zapp-text-muted)]">Account: {c.accountLabel}</p>
                )}
              </div>
              <button
                type="button"
                disabled={readOnly || testingProvider === c.id}
                onClick={async () => {
                  setTestingProvider(c.id);
                  try {
                    const res = await api.testWorkspaceIntegration(workspace.id, c.id);
                    onNotice(res.message);
                  } catch (err) {
                    onError(err instanceof Error ? err.message : 'Test failed.');
                  } finally {
                    setTestingProvider(null);
                  }
                }}
                className="min-h-[36px] shrink-0 rounded-lg border border-[var(--zapp-border)] px-3 py-1.5 text-[12px] font-medium hover:bg-[var(--zapp-bg-elevated)]"
              >
                {testingProvider === c.id ? 'Testing...' : 'Verify Connection'}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--zapp-border)]">
          <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
            Workspace Tool Allowlist ({data.tools.filter((t) => t.enabledInWorkspace).length}/{data.tools.length})
          </h3>
        </div>
        <div className="divide-y divide-[var(--zapp-border)]">
          {data.tools.map((tool) => (
            <div key={tool.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-[var(--zapp-text-primary)]">
                  {tool.name} · <span className="font-mono text-[11px] text-[var(--zapp-text-muted)]">{tool.riskLevel}</span>
                  {tool.mandatoryHumanApproval && (
                    <span className="ml-2 text-[11px] text-amber-600 dark:text-amber-400">
                      Mandatory approval enforced
                    </span>
                  )}
                </p>
                <p className="text-[12px] text-[var(--zapp-text-secondary)] truncate">{tool.description}</p>
              </div>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => void toggleTool(tool.id)}
                className={`min-h-[36px] shrink-0 rounded-lg px-3 py-1 text-[12px] font-medium border ${
                  tool.enabledInWorkspace
                    ? 'bg-[#1F6FFF] border-[#1F6FFF] text-white'
                    : 'border-[var(--zapp-border)] text-[var(--zapp-text-secondary)]'
                }`}
              >
                {tool.enabledInWorkspace ? 'Enabled' : 'Disabled'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function WorkspaceActivityUsagePanel({
  activity,
  usage,
}: {
  activity: WorkspaceActivityItem[];
  usage: WorkspaceUsageSummaryData;
}) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: 'Total Spent', value: `$${usage.spentUsd.toFixed(4)}` },
          { label: 'Budget Remaining', value: `$${usage.remainingUsd.toFixed(4)}` },
          { label: 'Today Spend / Cap', value: `$${usage.todaySpentUsd.toFixed(4)} / $${usage.dailyLimitUsd.toFixed(2)}` },
          {
            label: 'Total Tokens',
            value: `${(usage.totalPromptTokens + usage.totalCompletionTokens).toLocaleString()}`,
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-4"
          >
            <p className="text-[12px] text-[var(--zapp-text-secondary)]">{kpi.label}</p>
            <p className="mt-1 font-mono tabular-nums text-[16px] font-semibold text-[var(--zapp-text-primary)]">
              {kpi.value}
            </p>
          </div>
        ))}
      </div>

      {usage.estimatedEntriesCount > 0 && (
        <p className="text-[12px] text-[var(--zapp-text-secondary)]">
          Cost transparency: {usage.actualEntriesCount} reported ledger entry(s), {usage.estimatedEntriesCount}{' '}
          estimated cost entry(s)
          {usage.pricingUnavailableEntriesCount > 0
            ? `, ${usage.pricingUnavailableEntriesCount} call(s) where provider pricing was unavailable.`
            : '.'}
        </p>
      )}

      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--zapp-border)]">
          <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
            Workspace Chronological Activity ({activity.length})
          </h3>
        </div>
        {activity.length === 0 ? (
          <p className="p-6 text-[13px] text-[var(--zapp-text-secondary)]">No recorded workspace activity yet.</p>
        ) : (
          <div className="divide-y divide-[var(--zapp-border)]">
            {activity.map((ev) => (
              <div key={ev.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[var(--zapp-text-primary)]">{ev.title}</p>
                  {ev.summary && <p className="text-[12px] text-[var(--zapp-text-secondary)]">{ev.summary}</p>}
                </div>
                <span className="font-mono tabular-nums text-[11px] text-[var(--zapp-text-muted)] shrink-0">
                  {ev.actorType} · {new Date(ev.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkspaceSettingsPanel({
  workspace,
  onRefresh,
  onDeleted,
  onError,
  onNotice,
}: SharedPanelProps & {
  onDeleted: () => Promise<void>;
}) {
  const [name, setName] = useState(workspace.name);
  const [objective, setObjective] = useState(workspace.objective);
  const [instructions, setInstructions] = useState(workspace.customInstructions);
  const [budgetLimit, setBudgetLimit] = useState(String(workspace.budgetLimitUsd));
  const [dailyLimit, setDailyLimit] = useState(String(workspace.dailyLimitUsd));
  const [retentionDays, setRetentionDays] = useState(String(workspace.retentionDays));
  const [confirmDeleteText, setConfirmDeleteText] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.updateMasterWorkspace(workspace.id, {
        name: name.trim(),
        objective: objective.trim(),
        customInstructions: instructions.trim(),
        budgetLimitUsd: Number(budgetLimit) || workspace.budgetLimitUsd,
        dailyLimitUsd: Number(dailyLimit) || workspace.dailyLimitUsd,
        retentionDays: Number(retentionDays) || workspace.retentionDays,
      });
      onNotice('Workspace settings saved.');
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-5 space-y-4"
      >
        <h3 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">
          Workspace Rules, Budget &amp; Retention
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[14px]"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                Budget ($)
              </label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={budgetLimit}
                onChange={(e) => setBudgetLimit(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2.5 font-mono text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                Daily ($)
              </label>
              <input
                type="number"
                step="0.05"
                min="0.05"
                value={dailyLimit}
                onChange={(e) => setDailyLimit(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2.5 font-mono text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
                Retention (d)
              </label>
              <input
                type="number"
                min="7"
                max="365"
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-2.5 font-mono text-[13px]"
              />
            </div>
          </div>
        </div>

        <div>
          <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">Objective</label>
          <textarea
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            rows={2}
            className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[13px]"
          />
        </div>

        <div>
          <label className="block text-[12px] font-medium text-[var(--zapp-text-secondary)] mb-1">
            Persistent Charter &amp; Agent Rules
          </label>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={3}
            className="w-full rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 py-2 text-[13px]"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="min-h-[42px] rounded-xl bg-[#1F6FFF] px-5 py-2 text-[13px] font-medium text-white disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Lifecycle Controls: Archive / Restore / Delete */}
      <div className="rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-[14px] font-semibold text-[var(--zapp-text-primary)]">Workspace Lifecycle</h4>
            <p className="text-[12px] text-[var(--zapp-text-secondary)]">
              Archive preserves read-only records and deliverables; restore reactivates execution.
            </p>
          </div>
          {workspace.status === 'archived' ? (
            <button
              type="button"
              onClick={async () => {
                await api.restoreMasterWorkspace(workspace.id);
                onNotice('Workspace restored.');
                await onRefresh();
              }}
              className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-[13px] font-medium text-white"
            >
              <RotateCcw className="h-4 w-4" />
              Restore Workspace
            </button>
          ) : (
            <button
              type="button"
              onClick={async () => {
                await api.archiveMasterWorkspace(workspace.id);
                onNotice('Workspace archived.');
                await onRefresh();
              }}
              className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl border border-[var(--zapp-border)] px-4 text-[13px] font-medium text-[var(--zapp-text-primary)]"
            >
              <Archive className="h-4 w-4" />
              Archive Workspace
            </button>
          )}
        </div>

        <div className="border-t border-[var(--zapp-border)] pt-4 space-y-2">
          <p className="text-[13px] font-medium text-rose-600 dark:text-rose-400">
            Delete Workspace Permanently
          </p>
          <p className="text-[12px] text-[var(--zapp-text-secondary)]">
            Type <span className="font-mono font-semibold text-[var(--zapp-text-primary)]">{workspace.name}</span> to
            confirm cascading removal of tasks, uploaded files, knowledge, and generated artifacts.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={confirmDeleteText}
              onChange={(e) => setConfirmDeleteText(e.target.value)}
              placeholder={workspace.name}
              className="flex-1 min-h-[40px] rounded-xl border border-[var(--zapp-border)] bg-[var(--zapp-bg-canvas)] px-3 text-[13px]"
            />
            <button
              type="button"
              disabled={confirmDeleteText.trim() !== workspace.name.trim()}
              onClick={async () => {
                await api.deleteMasterWorkspace(workspace.id);
                await onDeleted();
              }}
              className="min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 px-4 text-[13px] font-medium text-white"
            >
              <Trash2 className="h-4 w-4" />
              Delete Forever
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
