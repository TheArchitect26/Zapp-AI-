import { ArrowUpRight, Brain, Check, Cloud, CreditCard, Menu, Pencil, Plus, RotateCcw, Smartphone, Sparkles, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { auth } from '../lib/firebase';
import type { LanguageCode, MemoryItem, SafeUser, UserPersonaProfile } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsViewProps {
  user: SafeUser;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenMobileMenu: () => void;
  onOpenBilling: () => void;
  onUserUpdated: (user: SafeUser) => void;
  memories: MemoryItem[];
  personaProfile: UserPersonaProfile | null;
  onPersonaProfileUpdated: (profile: UserPersonaProfile) => void;
  onRefreshMemories: () => Promise<void>;
}

const LANGUAGES: Array<{ code: LanguageCode; label: string }> = [
  { code: 'en', label: 'English (South Africa)' },
  { code: 'zu', label: 'isiZulu' },
  { code: 'xh', label: 'isiXhosa' },
  { code: 'af', label: 'Afrikaans' },
  { code: 'st', label: 'Sesotho' },
  { code: 'tn', label: 'Setswana' },
];

export function SettingsView({
  user,
  theme,
  onToggleTheme,
  onOpenMobileMenu,
  onOpenBilling,
  onUserUpdated,
  memories,
  personaProfile,
  onPersonaProfileUpdated,
  onRefreshMemories,
}: SettingsViewProps) {
  const [fullName, setFullName] = useState(user.full_name);
  const [language, setLanguage] = useState<LanguageCode>(user.preferred_language);
  const [memoryEnabled, setMemoryEnabled] = useState(user.memory_enabled);

  const [newMemory, setNewMemory] = useState('');
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');
  const [resettingPersona, setResettingPersona] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState('');
  const [passwordNotice, setPasswordNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileNotice('');
    setErrorMsg('');
    try {
      const { user: updated } = await api.updateProfile({
        full_name: fullName,
        preferred_language: language,
        memory_enabled: memoryEnabled,
        theme_preference: theme,
      });
      onUserUpdated(updated);
      setProfileNotice('Settings saved.');
      setTimeout(() => setProfileNotice(''), 2000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddMemory = async (e: FormEvent) => {
    e.preventDefault();
    if (!newMemory.trim()) return;
    setErrorMsg('');
    try {
      await api.createMemory({ content: newMemory.trim(), category: 'preference' });
      setNewMemory('');
      await onRefreshMemories();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save memory.');
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordNotice('');
    setErrorMsg('');
    try {
      await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPasswordNotice('Password changed successfully.');
      setTimeout(() => setPasswordNotice(''), 2500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to change password.');
    }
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
            Settings & Account
          </h1>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-4xl space-y-6">
          {errorMsg && (
            <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {/* Profile & Language */}
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Profile & Preferences
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">{user.email}</p>
              </div>
              <button
                type="button"
                onClick={onToggleTheme}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Theme: {theme === 'dark' ? 'Dark' : 'Light'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Full name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Primary South African Language
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                >
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex items-start gap-3 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={memoryEnabled}
                onChange={(e) => setMemoryEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 text-blue-600"
              />
              <span className="text-xs text-zinc-700 dark:text-zinc-300">
                <span className="font-medium block">Enable cross-conversation personal memory & adaptive persona (opt-in)</span>
                <span className="text-zinc-500 dark:text-zinc-400">
                  When enabled, Zapp AI automatically remembers key facts, goals, and communication preferences across all your conversations and adapts its style to suit you over time.
                </span>
              </span>
            </label>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                {profileNotice && <Check className="h-3.5 w-3.5" />}
                {profileNotice}
              </span>
              <button
                type="submit"
                disabled={savingProfile}
                className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white transition-colors"
              >
                {savingProfile ? 'Saving...' : 'Save preferences'}
              </button>
            </div>
          </form>

          {/* Adaptive AI Persona Profile */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 inline-flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-blue-500" />
                  <span>Adaptive AI Persona</span>
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Zapp AI progressively tailors its tone, depth, and formatting as you continue chatting across conversations.
                </p>
              </div>
              <button
                type="button"
                disabled={resettingPersona || !personaProfile || personaProfile.interaction_count === 0}
                onClick={async () => {
                  setResettingPersona(true);
                  setErrorMsg('');
                  try {
                    const res = await api.resetMemoryPersona();
                    onPersonaProfileUpdated(res.personaProfile);
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Unable to reset adaptive style.');
                  } finally {
                    setResettingPersona(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{resettingPersona ? 'Resetting...' : 'Reset learned style'}</span>
              </button>
            </div>

            {personaProfile ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                    <p className="text-zinc-500">Interactions Learned</p>
                    <p className="mt-1 font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                      {personaProfile.interaction_count}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                    <p className="text-zinc-500">Adapted Tone</p>
                    <p className="mt-1 font-semibold capitalize text-zinc-900 dark:text-zinc-100">
                      {personaProfile.preferred_tone}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                    <p className="text-zinc-500">Detail & Format</p>
                    <p className="mt-1 font-semibold capitalize text-zinc-900 dark:text-zinc-100">
                      {personaProfile.preferred_detail} · {personaProfile.preferred_format.replace('_', ' ')}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                    <p className="text-zinc-500">Fit Stage</p>
                    <p className="mt-1 font-semibold capitalize text-blue-600 dark:text-blue-400">
                      {personaProfile.maturity_stage}
                    </p>
                  </div>
                </div>

                {personaProfile.primary_topics.length > 0 && (
                  <p className="text-xs text-zinc-600 dark:text-zinc-400">
                    Frequent domains:{' '}
                    <span className="font-medium text-zinc-800 dark:text-zinc-200">
                      {personaProfile.primary_topics.map((t) => t.topic).join(' · ')}
                    </span>
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                Start chatting with personal memory enabled and Zapp AI will calibrate to your style automatically.
              </p>
            )}
          </div>

          {/* Memory Management */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Brain className="h-4 w-4 text-blue-500" />
              <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                Cross-Conversation Memory ({memories.length})
              </h2>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Facts, preferences, and ongoing goals recalled automatically across your conversations. You can add, edit, or remove any note at any time.
            </p>

            <form onSubmit={handleAddMemory} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={newMemory}
                onChange={(e) => setNewMemory(e.target.value)}
                placeholder="e.g. I run a Johannesburg logistics company and prefer ZAR figures."
                className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-base sm:text-sm text-zinc-900 dark:text-zinc-100"
              />
              <button
                type="submit"
                className="inline-flex h-10 sm:h-auto items-center justify-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </form>

            {memories.length === 0 ? (
              <p className="text-xs text-zinc-500 py-2">No memory items saved or learned yet.</p>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {memories.map((m) => {
                  const isEditing = editingMemoryId === m.id;
                  return (
                    <li key={m.id} className="flex items-start justify-between gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={editingMemoryText}
                              onChange={(e) => setEditingMemoryText(e.target.value)}
                              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-900 dark:text-zinc-100"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                if (editingMemoryText.trim().length < 3) return;
                                await api.updateMemory(m.id, { content: editingMemoryText.trim() });
                                setEditingMemoryId(null);
                                await onRefreshMemories();
                              }}
                              aria-label="Save edited memory"
                              className="p-1.5 text-emerald-600 hover:text-emerald-500"
                            >
                              <Check className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMemoryId(null)}
                              aria-label="Cancel editing memory"
                              className="p-1.5 text-zinc-400 hover:text-zinc-600"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <p className="text-sm text-zinc-800 dark:text-zinc-200">{m.content}</p>
                            <p className="text-[11px] text-zinc-400 mt-0.5 capitalize">
                              {m.category}
                              {m.mention_count && m.mention_count > 1 ? ` · Reinforced ${m.mention_count}x` : ''}
                              {' · '}
                              {new Date(m.last_seen_at || m.created_at).toLocaleDateString()}
                            </p>
                          </>
                        )}
                      </div>
                      {!isEditing && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMemoryId(m.id);
                              setEditingMemoryText(m.content);
                            }}
                            aria-label="Edit memory"
                            className="p-1.5 text-zinc-400 hover:text-blue-500"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteMemory(m.id);
                              await onRefreshMemories();
                            }}
                            aria-label="Delete memory"
                            className="p-1.5 text-zinc-400 hover:text-red-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Security / Password */}
          <form
            onSubmit={handleChangePassword}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4"
          >
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Change Password
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Current password
                </label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  New password (8+ chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-emerald-600 dark:text-emerald-400">{passwordNotice}</span>
              <button
                type="submit"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Update password
              </button>
            </div>
          </form>

          {/* App Installability & Cloud Sync */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 inline-flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-blue-500" />
                  <span>Mobile App & Cloud Sync</span>
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Install Zapp AI to your Android or iOS home screen for a standalone app experience, and sync conversations via Google Sign-In.
                </p>
              </div>
              <PWAInstallButton />
            </div>

            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
                <Cloud className="h-4 w-4 text-blue-500 shrink-0" />
                <span>
                  {auth.currentUser
                    ? `Cloud backup active (${auth.currentUser.email})`
                    : 'Sign in with Google on the login screen to enable automatic cloud backup across devices.'}
                </span>
              </span>
            </div>
          </div>

          {/* Subscription & Credit Allowance Summary */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 inline-flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-blue-500" />
                  <span>Subscription & Usage Credits</span>
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Active plan:{' '}
                  <span className="font-semibold text-zinc-800 dark:text-zinc-200 capitalize">
                    {user.credits?.planName || user.plan_tier}
                  </span>
                  {user.credits ? (
                    <>
                      {' '}·{' '}
                      <span className="font-mono tabular-nums">
                        {user.credits.totalRemaining.toLocaleString()} credits remaining
                      </span>
                      {' '}· Resets{' '}
                      {new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' }).format(
                        new Date(user.credits.resetAt)
                      )}
                    </>
                  ) : null}
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenBilling}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-medium text-white transition-colors"
              >
                <span>Manage Plans & Top-Ups</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {user.credits && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                  <p className="text-zinc-500">Monthly Allowance</p>
                  <p className="mt-1 font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                    {user.credits.monthlyAllocated.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                  <p className="text-zinc-500">Monthly Used</p>
                  <p className="mt-1 font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
                    {user.credits.monthlyUsed.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                  <p className="text-zinc-500">Top-Up Credits</p>
                  <p className="mt-1 font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                    {user.credits.topupRemaining.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
                  <p className="text-zinc-500">Status</p>
                  <p className="mt-1 font-semibold capitalize text-zinc-900 dark:text-zinc-100">
                    {user.credits.subscriptionStatus.replace('_', ' ')}
                  </p>
                </div>
              </div>
            )}
          </div>
          {/* Privacy & AI Processing Disclosure */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 space-y-2">
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Privacy & Data Processing
            </h2>
            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              Zapp AI routes requests securely through external AI service providers on our backend to generate responses, analyse uploaded documents, and perform web research when enabled. Provider credentials stay strictly on the server, account conversations remain isolated to your profile, and your personal identity details are not shared unnecessarily in AI requests.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
