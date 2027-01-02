import { onAuthStateChanged, signOut } from 'firebase/auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminView } from './components/AdminView';
import { AuthScreen } from './components/AuthScreen';
import { AutonomyCoreView } from './components/AutonomyCoreView';
import { ChatWorkspace } from './components/ChatWorkspace';
import { CollectiveDebateView } from './components/CollectiveDebateView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OwnerCommandCentre } from './components/OwnerCommandCentre';
import { ProjectsView } from './components/ProjectsView';
import { SavedKnowledgeModal } from './components/SavedKnowledgeModal';
import { SettingsView } from './components/SettingsView';
import { Sidebar, type WorkspaceSection } from './components/Sidebar';
import { SubscriptionView } from './components/SubscriptionView';
import { ToolsView } from './components/ToolsView';
import { WorkspacesView } from './components/WorkspacesView';
import { api } from './lib/api';
import {
  deleteConversationFromCloud,
  deleteMemoryFromCloud,
  deleteProjectFromCloud,
  fetchCloudMessages,
  fetchCloudWorkspaceSnapshot,
  syncConversationToCloud,
  syncMemoryToCloud,
  syncMessageToCloud,
  syncProjectToCloud,
  syncUserProfileToCloud,
} from './lib/cloudSync';
import { auth } from './lib/firebase';
import type {
  AgentDefinition,
  AgentWorkspace,
  ChatMessage,
  ConversationItem,
  CreditSummary,
  MemoryItem,
  ModelPresetInfo,
  OrchestrationMode,
  PresetId,
  ProjectItem,
  SafeUser,
  ToolDefinition,
  UserPersonaProfile,
} from './types';

export default function App() {
  const [user, setUser] = useState<SafeUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  const [activeSection, setActiveSection] = useState<WorkspaceSection>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('billing') || params.has('trxref') || params.has('reference')) {
      return 'billing';
    }
    return 'chat';
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);

  const [presets, setPresets] = useState<ModelPresetInfo[]>([]);
  const [tools, setTools] = useState<ToolDefinition[]>([]);
  const [webResearchEnabled, setWebResearchEnabled] = useState(true);
  const [memoryFeatureEnabled, setMemoryFeatureEnabled] = useState(true);

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [activeConversation, setActiveConversation] = useState<ConversationItem | null>(null);

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectItem | null>(null);
  const [activeTool, setActiveTool] = useState<ToolDefinition | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<PresetId>('zapp-fast');
  const [workspaces, setWorkspaces] = useState<AgentWorkspace[]>([]);
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('ws-general-intelligence');
  const [selectedOrchestrationMode, setSelectedOrchestrationMode] = useState<OrchestrationMode>('auto');
  const [draftPrompt, setDraftPrompt] = useState('');

  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [personaProfile, setPersonaProfile] = useState<UserPersonaProfile | null>(null);
  const [savedKnowledgeOpen, setSavedKnowledgeOpen] = useState(false);
  const [externalModelSheetOpen, setExternalModelSheetOpen] = useState(false);
  const hydratedCloudUidRef = useRef<string | null>(null);

  // Apply theme class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      if (user) {
        api.updateProfile({ theme_preference: next }).catch(() => {});
      }
      return next;
    });
  }, [user]);

  const loadWorkspaceData = useCallback(async () => {
    const isAdmin = user?.role === 'admin';
    const [modelsRes, convsRes, projectsRes, memRes, wsRes] = await Promise.all([
      api.getModelsAndTools(),
      api.getConversations({ q: searchQuery, archived: showArchived }),
      api.getProjects(),
      api.getMemories(),
      isAdmin
        ? api.getWorkspaces().catch(() => ({ workspaces: [] as AgentWorkspace[], agents: [] as AgentDefinition[] }))
        : Promise.resolve({ workspaces: [] as AgentWorkspace[], agents: [] as AgentDefinition[] }),
    ]);

    setPresets(modelsRes.presets);
    setTools(modelsRes.tools);
    setWebResearchEnabled(modelsRes.features.webResearch);
    setMemoryFeatureEnabled(modelsRes.features.memory);
    setConversations(convsRes.conversations);
    setProjects(projectsRes.projects);
    setMemories(memRes.memories);
    if (wsRes.workspaces.length > 0) setWorkspaces(wsRes.workspaces);
    if (wsRes.agents.length > 0) setAgents(wsRes.agents);
    if (memRes.personaProfile) setPersonaProfile(memRes.personaProfile);
    return { convs: convsRes.conversations, projects: projectsRes.projects, memories: memRes.memories };
  }, [searchQuery, showArchived, user?.role]);

  const refreshWorkspaces = useCallback(async () => {
    if (user?.role !== 'admin') return;
    const wsRes = await api.getWorkspaces();
    setWorkspaces(wsRes.workspaces);
    setAgents(wsRes.agents);
  }, [user?.role]);

  useEffect(() => {
    api
      .me()
      .then((res) => {
        setUser(res.user);
        setTheme(res.user.theme_preference || 'dark');
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setAuthChecked(true);
      });
  }, []);

  useEffect(() => {
    const handleUnauthorized = () => {
      setUser(null);
      setActiveConversation(null);
      setAuthNotice('Your session expired or needs sign-in in this browser context. Please sign in to continue.');
    };
    window.addEventListener('zapp:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('zapp:unauthorized', handleUnauthorized);
  }, []);

  useEffect(() => {
    if (!user) return;
    loadWorkspaceData()
      .then(async (loaded) => {
        const fbUser = auth.currentUser;
        if (!fbUser || !fbUser.emailVerified || hydratedCloudUidRef.current === fbUser.uid) return;
        hydratedCloudUidRef.current = fbUser.uid;
        try {
          await syncUserProfileToCloud(user);
          const cloud = await fetchCloudWorkspaceSnapshot();
          if (cloud) {
            const localConvIds = new Set(loaded.convs.map((c) => c.id));
            const localProjIds = new Set(loaded.projects.map((p) => p.id));
            const localMemIds = new Set(loaded.memories.map((m) => m.id));

            const missingProjects = cloud.projects.filter((p) => !localProjIds.has(p.id));
            const missingConvs = cloud.conversations.filter((c) => !localConvIds.has(c.id));
            const missingMems = cloud.memories.filter((m) => !localMemIds.has(m.id));
            const missingMsgs: Array<{
              id: string;
              conversation_id: string;
              role: string;
              content: string;
              created_at?: string;
            }> = [];

            for (const c of missingConvs.slice(0, 20)) {
              const msgs = await fetchCloudMessages(c.id);
              for (const m of msgs) {
                missingMsgs.push({
                  id: m.id,
                  conversation_id: c.id,
                  role: m.role,
                  content: m.content,
                  created_at: m.created_at,
                });
              }
            }

            if (missingProjects.length || missingConvs.length || missingMems.length || missingMsgs.length) {
              await api.hydrateWorkspace({
                projects: missingProjects,
                conversations: missingConvs,
                memories: missingMems,
                messages: missingMsgs,
              });
              await loadWorkspaceData();
            }

            for (const p of loaded.projects) await syncProjectToCloud(p);
            for (const c of loaded.convs) await syncConversationToCloud(c);
            for (const m of loaded.memories) await syncMemoryToCloud(m);
          }
        } catch {
          // Non-fatal cloud sync fallback
        }
      })
      .catch(() => {});
  }, [user, loadWorkspaceData]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, () => {});
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!user || user.role === 'admin') return;
    if (
      activeSection === 'collective' ||
      activeSection === 'workspaces' ||
      activeSection === 'autonomy' ||
      activeSection === 'owner_command' ||
      activeSection === 'admin'
    ) {
      setActiveSection('chat');
    }
  }, [user, activeSection]);

  const handleRefreshConversations = useCallback(
    async (selectId?: string) => {
      const res = await api.getConversations({ q: searchQuery, archived: showArchived });
      setConversations(res.conversations);
      if (selectId) {
        const found = res.conversations.find((c) => c.id === selectId);
        if (found) {
          setActiveConversation(found);
          if (auth.currentUser?.emailVerified) {
            syncConversationToCloud(found).catch(() => {});
            api
              .getMessages(found.id)
              .then(async (msgRes) => {
                const msgs = (msgRes.messages || []) as unknown as ChatMessage[];
                for (const m of msgs.slice(-6)) {
                  await syncMessageToCloud(found.id, m);
                }
              })
              .catch(() => {});
          }
        }
      }
    },
    [searchQuery, showArchived]
  );

  const handleRenameConversation = useCallback(
    async (id: string, newTitle: string) => {
      const res = await api.updateConversation(id, { title: newTitle });
      if (auth.currentUser?.emailVerified) syncConversationToCloud(res.conversation).catch(() => {});
      await handleRefreshConversations(activeConversation?.id === id ? id : undefined);
    },
    [activeConversation?.id, handleRefreshConversations]
  );

  const handleRefreshMemories = useCallback(async () => {
    const res = await api.getMemories();
    const currentIds = new Set(res.memories.map((m) => m.id));
    if (auth.currentUser?.emailVerified) {
      for (const prevMem of memories) {
        if (!currentIds.has(prevMem.id)) deleteMemoryFromCloud(prevMem.id).catch(() => {});
      }
      for (const m of res.memories) syncMemoryToCloud(m).catch(() => {});
    }
    setMemories(res.memories);
    if (res.personaProfile) setPersonaProfile(res.personaProfile);
  }, [memories]);

  const handleNewChat = () => {
    setActiveConversation(null);
    setActiveProject(null);
    setActiveTool(null);
    const currentWs = workspaces.find((w) => w.id === selectedWorkspaceId);
    setSelectedOrchestrationMode(currentWs?.defaultMode || 'auto');
    setActiveSection('chat');
  };

  const handleSelectConversation = (conv: ConversationItem) => {
    setActiveConversation(conv);
    setSelectedPreset(conv.preset || 'zapp-fast');
    setSelectedWorkspaceId(conv.workspace_id || 'ws-general-intelligence');
    setSelectedOrchestrationMode(conv.orchestration_mode || 'auto');
    setActiveProject(conv.project_id ? projects.find((p) => p.id === conv.project_id) || null : null);
    setActiveTool(conv.tool_id ? tools.find((t) => t.id === conv.tool_id) || null : null);
    setActiveSection('chat');
  };

  const handleStartChatInProject = (project: ProjectItem) => {
    setActiveConversation(null);
    setActiveProject(project);
    setActiveTool(null);
    setActiveSection('chat');
  };

  const handleLaunchTool = (tool: ToolDefinition, prompt?: string) => {
    setActiveConversation(null);
    setActiveProject(null);
    setActiveTool(tool);
    const recommendedInfo = presets.find((p) => p.preset_id === tool.recommendedPreset);
    setSelectedPreset(
      recommendedInfo && recommendedInfo.plan_allowed === false ? 'zapp-fast' : tool.recommendedPreset
    );
    if (prompt) setDraftPrompt(prompt);
    setActiveSection('chat');
  };

  const handleUpdateCreditsSummary = useCallback((credits: CreditSummary) => {
    setUser((prev) => (prev ? { ...prev, plan_tier: credits.planId, credits } : prev));
  }, []);

  const handleLogout = async () => {
    await api.logout();
    if (auth.currentUser) {
      await signOut(auth).catch(() => {});
    }
    hydratedCloudUidRef.current = null;
    setUser(null);
    setActiveConversation(null);
    setConversations([]);
    setProjects([]);
    setMemories([]);
    setPersonaProfile(null);
    setActiveSection('chat');
  };

  if (!authChecked) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-[#FAFAFB] dark:bg-[#09090B] text-zinc-500 text-sm">
        Loading Zapp AI...
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <OfflineIndicator />
        <AuthScreen
          theme={theme}
          onToggleTheme={toggleTheme}
          notice={authNotice}
          onAuthenticated={(authedUser) => {
            setAuthNotice('');
            setUser(authedUser);
            setTheme(authedUser.theme_preference || 'dark');
          }}
        />
      </>
    );
  }

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-[#FAFAFB] dark:bg-[#09090B]">
      <OfflineIndicator />
      <Sidebar
        user={user}
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        conversations={conversations}
        activeConversationId={activeConversation?.id || null}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        showArchived={showArchived}
        onToggleArchived={() => setShowArchived((v) => !v)}
        onNewChat={handleNewChat}
        onSelectConversation={handleSelectConversation}
        onRenameConversation={handleRenameConversation}
        onTogglePin={async (conv) => {
          const res = await api.updateConversation(conv.id, { is_pinned: !Boolean(conv.is_pinned) });
          if (auth.currentUser?.emailVerified) syncConversationToCloud(res.conversation).catch(() => {});
          await handleRefreshConversations();
        }}
        onToggleArchive={async (conv) => {
          const res = await api.updateConversation(conv.id, { is_archived: !Boolean(conv.is_archived) });
          if (auth.currentUser?.emailVerified) syncConversationToCloud(res.conversation).catch(() => {});
          if (activeConversation?.id === conv.id) setActiveConversation(null);
          await handleRefreshConversations();
        }}
        onDeleteConversation={async (id) => {
          await api.deleteConversation(id);
          if (auth.currentUser?.emailVerified) deleteConversationFromCloud(id).catch(() => {});
          if (activeConversation?.id === id) setActiveConversation(null);
          await handleRefreshConversations();
        }}
        onOpenSavedKnowledge={() => setSavedKnowledgeOpen(true)}
        savedKnowledgeCount={memories.length}
        onOpenModelSelector={() => {
          setActiveSection('chat');
          setExternalModelSheetOpen(true);
        }}
        onLogout={handleLogout}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        desktopCollapsed={desktopCollapsed}
        onToggleDesktopCollapse={() => setDesktopCollapsed((v) => !v)}
      />

      {activeSection === 'chat' && (
        <ChatWorkspace
          user={user}
          theme={theme}
          onToggleTheme={toggleTheme}
          mobileMenuOpen={mobileMenuOpen}
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
          desktopSidebarCollapsed={desktopCollapsed}
          onExpandDesktopSidebar={() => setDesktopCollapsed(false)}
          presets={presets}
          webResearchEnabled={webResearchEnabled}
          memoryFeatureEnabled={memoryFeatureEnabled}
          activeConversation={activeConversation}
          recentConversations={conversations}
          onSelectConversation={handleSelectConversation}
          onStartNewChat={handleNewChat}
          onRenameConversation={handleRenameConversation}
          activeProject={activeProject}
          activeTool={activeTool}
          selectedPreset={selectedPreset}
          onChangePreset={setSelectedPreset}
          externalModelSheetOpen={externalModelSheetOpen}
          onCloseExternalModelSheet={() => setExternalModelSheetOpen(false)}
          workspaces={workspaces}
          agents={agents}
          selectedWorkspaceId={selectedWorkspaceId}
          selectedOrchestrationMode={selectedOrchestrationMode}
          onChangeWorkspace={(ws) => {
            setSelectedWorkspaceId(ws.id);
            setSelectedOrchestrationMode(ws.defaultMode);
            if (activeConversation) {
              void api
                .updateConversation(activeConversation.id, {
                  workspace_id: ws.id,
                  orchestration_mode: ws.defaultMode,
                })
                .then(() => handleRefreshConversations(activeConversation.id))
                .catch(() => {});
            }
          }}
          onChangeOrchestrationMode={(mode) => {
            setSelectedOrchestrationMode(mode);
            if (activeConversation) {
              void api
                .updateConversation(activeConversation.id, { orchestration_mode: mode })
                .then(() => handleRefreshConversations(activeConversation.id))
                .catch(() => {});
            }
          }}
          onRefreshWorkspaces={refreshWorkspaces}
          draftPrompt={draftPrompt}
          onClearDraftPrompt={() => setDraftPrompt('')}
          onConversationCreatedOrUpdated={async (convId) => {
            await handleRefreshConversations(convId);
          }}
          onSavedMemory={() => {
            api
              .getMemories()
              .then((r) => {
                setMemories(r.memories);
                if (r.personaProfile) setPersonaProfile(r.personaProfile);
                if (auth.currentUser?.emailVerified) {
                  for (const m of r.memories.slice(0, 6)) {
                    syncMemoryToCloud(m).catch(() => {});
                  }
                }
              })
              .catch(() => {});
          }}
          onOpenBilling={() => setActiveSection('billing')}
          onCreditsUpdated={handleUpdateCreditsSummary}
        />
      )}

      {activeSection === 'collective' && user.role === 'admin' && (
        <CollectiveDebateView
          user={user}
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
        />
      )}

      {activeSection === 'workspaces' && user.role === 'admin' && (
        <WorkspacesView
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
        />
      )}

      {activeSection === 'autonomy' && user.role === 'admin' && (
        <AutonomyCoreView
          user={user}
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
        />
      )}

      {activeSection === 'projects' && (
        <ProjectsView
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
          projects={projects}
          onRefreshProjects={async () => {
            const res = await api.getProjects();
            const currentIds = new Set(res.projects.map((p) => p.id));
            if (auth.currentUser?.emailVerified) {
              for (const prevProj of projects) {
                if (!currentIds.has(prevProj.id)) deleteProjectFromCloud(prevProj.id).catch(() => {});
              }
              for (const p of res.projects) syncProjectToCloud(p).catch(() => {});
            }
            setProjects(res.projects);
          }}
          onStartChatInProject={handleStartChatInProject}
          onSelectConversation={handleSelectConversation}
        />
      )}

      {activeSection === 'tools' && (
        <ToolsView
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
          tools={tools}
          onLaunchTool={handleLaunchTool}
        />
      )}

      {activeSection === 'billing' && (
        <SubscriptionView
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
          onSummaryUpdated={handleUpdateCreditsSummary}
        />
      )}

      {activeSection === 'settings' && (
        <SettingsView
          user={user}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
          onOpenBilling={() => setActiveSection('billing')}
          onUserUpdated={(updated) => {
            setUser(updated);
            if (auth.currentUser?.emailVerified) syncUserProfileToCloud(updated).catch(() => {});
          }}
          memories={memories}
          personaProfile={personaProfile}
          onPersonaProfileUpdated={setPersonaProfile}
          onRefreshMemories={handleRefreshMemories}
        />
      )}

      {activeSection === 'owner_command' && user.role === 'admin' && (
        <OwnerCommandCentre
          user={user}
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
        />
      )}

      {activeSection === 'admin' && user.role === 'admin' && (
        <AdminView
          onOpenMobileMenu={() => setMobileMenuOpen((v) => !v)}
          onRefreshModels={async () => {
            const res = await api.getModelsAndTools();
            setPresets(res.presets);
            setWebResearchEnabled(res.features.webResearch);
            setMemoryFeatureEnabled(res.features.memory);
          }}
          onRefreshUser={async () => {
            const res = await api.me();
            setUser(res.user);
          }}
        />
      )}

      <SavedKnowledgeModal
        open={savedKnowledgeOpen}
        onClose={() => setSavedKnowledgeOpen(false)}
        memories={memories}
        memoryEnabled={Boolean(user.memory_enabled)}
        onRefreshMemories={handleRefreshMemories}
        onOpenSettings={() => setActiveSection('settings')}
      />
    </div>
  );
}
