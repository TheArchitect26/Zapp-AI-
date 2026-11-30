import {
  FileText,
  FolderPlus,
  Menu,
  MessageSquare,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { ConversationItem, DocumentItem, ProjectItem } from '../types';

interface ProjectsViewProps {
  onOpenMobileMenu: () => void;
  projects: ProjectItem[];
  onRefreshProjects: () => Promise<void>;
  onStartChatInProject: (project: ProjectItem) => void;
  onSelectConversation: (conv: ConversationItem) => void;
}

const PROJECT_CATEGORIES = [
  'Business development',
  'Studies',
  'Research',
  'Personal planning',
  'Software development',
  'General',
];

export function ProjectsView({
  onOpenMobileMenu,
  projects,
  onRefreshProjects,
  onStartChatInProject,
  onSelectConversation,
}: ProjectsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(projects[0]?.id || null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Business development');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');

  const [editInstructions, setEditInstructions] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [projectDocs, setProjectDocs] = useState<DocumentItem[]>([]);
  const [projectConvs, setProjectConvs] = useState<ConversationItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedProject = projects.find((p) => p.id === selectedId) || null;

  useEffect(() => {
    if (!selectedId && projects.length > 0) {
      setSelectedId(projects[0].id);
    }
  }, [projects, selectedId]);

  useEffect(() => {
    if (!selectedProject) {
      setProjectDocs([]);
      setProjectConvs([]);
      return;
    }
    setEditInstructions(selectedProject.instructions || '');
    setEditDescription(selectedProject.description || '');
    Promise.all([
      api.getDocuments(selectedProject.id),
      api.getConversations({ projectId: selectedProject.id }),
    ])
      .then(([docsRes, convsRes]) => {
        setProjectDocs(docsRes.documents);
        setProjectConvs(convsRes.conversations);
      })
      .catch(() => {
        // ignore
      });
  }, [selectedProject?.id]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSaving(true);
    try {
      const { project } = await api.createProject({ name, category, description, instructions });
      await onRefreshProjects();
      setSelectedId(project.id);
      setCreating(false);
      setName('');
      setDescription('');
      setInstructions('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create project.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDetails = async () => {
    if (!selectedProject) return;
    setSaving(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      await api.updateProject(selectedProject.id, {
        description: editDescription,
        instructions: editInstructions,
      });
      await onRefreshProjects();
      setStatusMsg('Project instructions saved.');
      setTimeout(() => setStatusMsg(''), 2000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save changes.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadDoc = async (e: ChangeEvent<HTMLInputElement>) => {
    if (!selectedProject || !e.target.files?.length) return;
    setUploading(true);
    setErrorMsg('');
    try {
      for (const f of Array.from(e.target.files)) {
        await api.uploadDocument(f, { projectId: selectedProject.id });
      }
      const docsRes = await api.getDocuments(selectedProject.id);
      setProjectDocs(docsRes.documents);
      await onRefreshProjects();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Document upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    if (!selectedProject) return;
    await api.deleteDocument(docId);
    const docsRes = await api.getDocuments(selectedProject.id);
    setProjectDocs(docsRes.documents);
    await onRefreshProjects();
  };

  const handleDeleteProject = async (id: string) => {
    await api.deleteProject(id);
    await onRefreshProjects();
    setSelectedId(null);
  };

  return (
    <div className="flex h-full flex-1 flex-col min-w-0 bg-zinc-50 dark:bg-[#09090B]">
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#09090B] px-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Projects
          </h1>
        </div>
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>{creating ? 'Cancel' : 'New project'}</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {errorMsg && (
            <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {creating && (
            <form
              onSubmit={handleCreate}
              className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4"
            >
              <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                Create isolated project workspace
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    Project name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Gauteng Tender Bid 2026"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    Category
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                  >
                    {PROJECT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Short description
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Purpose and scope of this workspace"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Project system instructions
                </label>
                <textarea
                  rows={3}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Instructions applied to every conversation inside this project (tone, formatting, local rules, constraints)..."
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-sm font-medium text-white transition-colors"
                >
                  {saving ? 'Creating...' : 'Create project'}
                </button>
              </div>
            </form>
          )}

          {projects.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-10 text-center">
              <p className="font-display text-base font-medium text-zinc-900 dark:text-zinc-100">
                No projects yet
              </p>
              <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                Keep business development, university studies, software builds, or tender research separated with dedicated instructions and attached documents.
              </p>
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-sm font-medium text-white transition-colors"
              >
                <Plus className="h-4 w-4" />
                <span>Create your first project</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Project List */}
              <div className="lg:col-span-4 space-y-2">
                {projects.map((p) => {
                  const active = selectedProject?.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className={`w-full rounded-xl border p-4 text-left transition-colors ${
                        active
                          ? 'border-blue-500 bg-white dark:bg-[#111114]'
                          : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] hover:border-zinc-300 dark:hover:border-zinc-700'
                      }`}
                    >
                      <p className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {p.name}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        {p.category} · <span className="tabular-nums">{p.conversation_count || 0}</span> chats ·{' '}
                        <span className="tabular-nums">{p.document_count || 0}</span> docs
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Project Detail */}
              {selectedProject && (
                <div className="lg:col-span-8 space-y-5">
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">{selectedProject.category}</p>
                        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-50">
                          {selectedProject.name}
                        </h2>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onStartChatInProject(selectedProject)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-medium text-white transition-colors"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>New chat in project</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteProject(selectedProject.id)}
                          aria-label="Delete project"
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-red-500 hover:border-red-300 dark:hover:border-red-900 transition-colors"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
                          Description
                        </label>
                        <input
                          type="text"
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
                          Custom system instructions
                        </label>
                        <textarea
                          rows={4}
                          value={editInstructions}
                          onChange={(e) => setEditInstructions(e.target.value)}
                          placeholder="Define context, tone, or rules applied to all chats in this project..."
                          className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-emerald-600 dark:text-emerald-400">{statusMsg}</span>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveDetails()}
                          className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                        >
                          {saving ? 'Saving...' : 'Save instructions'}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Project Documents */}
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Project Documents
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          Attached documents are automatically included as context in project chats.
                        </p>
                      </div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".pdf,.docx,.txt,.csv,.md,.json,.png,.jpg,.jpeg,.webp"
                        multiple
                        className="hidden"
                        onChange={(e) => void handleUploadDoc(e)}
                      />
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>{uploading ? 'Uploading...' : 'Add file'}</span>
                      </button>
                    </div>

                    {projectDocs.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-2">No documents attached to this project yet.</p>
                    ) : (
                      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {projectDocs.map((d) => (
                          <li key={d.id} className="flex items-center justify-between gap-3 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <FileText className="h-4 w-4 text-blue-500 shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                                  {d.filename}
                                </p>
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                                  {d.summary}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleDeleteDoc(d.id)}
                              aria-label={`Remove ${d.filename}`}
                              className="p-1.5 text-zinc-400 hover:text-red-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Project Conversations */}
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-3">
                    <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Project Conversations
                    </h3>
                    {projectConvs.length === 0 ? (
                      <p className="text-xs text-zinc-500">No conversations inside this project yet.</p>
                    ) : (
                      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {projectConvs.map((c) => (
                          <li key={c.id} className="py-2">
                            <button
                              type="button"
                              onClick={() => onSelectConversation(c)}
                              className="w-full flex items-center justify-between gap-2 text-left text-xs text-zinc-800 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400"
                            >
                              <span className="inline-flex items-center gap-2 truncate">
                                <MessageSquare className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                                <span className="truncate">{c.title}</span>
                              </span>
                              <span className="text-[11px] text-zinc-400 font-mono shrink-0">
                                {new Date(c.updated_at).toLocaleDateString()}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
