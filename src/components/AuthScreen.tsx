import { signInWithPopup } from 'firebase/auth';
import { ArrowRight, Eye, EyeOff, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { auth, googleAuthProvider } from '../lib/firebase';
import type { SafeUser } from '../types';
import { ZappLogo } from './ZappLogo';

interface AuthScreenProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  notice?: string;
  onAuthenticated: (user: SafeUser) => void;
}

type AuthMode = 'login' | 'register' | 'reset';

export function AuthScreen({ theme, onToggleTheme, notice, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [hasAdmin, setHasAdmin] = useState<boolean>(true);
  const [requiresPasscode, setRequiresPasscode] = useState<boolean>(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [claimAdmin, setClaimAdmin] = useState(false);
  const [adminPasscode, setAdminPasscode] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetStage, setResetStage] = useState<'request' | 'complete'>('request');

  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState(notice || '');

  useEffect(() => {
    if (notice) setInfoMessage(notice);
  }, [notice]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramEmail = params.get('resetEmail');
    const paramCode = params.get('resetCode');
    if (paramEmail && paramCode) {
      setEmail(paramEmail);
      setResetCode(paramCode);
      setMode('reset');
      setResetStage('complete');
      setInfoMessage('Enter a new password to complete your reset.');
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  useEffect(() => {
    api
      .bootstrapStatus()
      .then((res) => {
        setHasAdmin(res.hasAdmin);
        setRequiresPasscode(res.requiresPasscode);
        if (!res.hasAdmin && !new URLSearchParams(window.location.search).get('resetCode')) {
          setMode('register');
          setClaimAdmin(true);
        }
      })
      .catch(() => {
        // ignore initial status error
      });
  }, []);

  const handleGoogleSignIn = async () => {
    setError('');
    setInfoMessage('');
    setLoading(true);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await credential.user.getIdToken();
      const { user } = await api.loginWithFirebase(idToken);
      onAuthenticated(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');
    setLoading(true);

    try {
      if (mode === 'login') {
        const { user } = await api.login({ email, password });
        onAuthenticated(user);
      } else if (mode === 'register') {
        const { user } = await api.register({
          email,
          password,
          fullName,
          claimAdmin: !hasAdmin && claimAdmin,
          adminPasscode: adminPasscode || undefined,
        });
        onAuthenticated(user);
      } else if (mode === 'reset') {
        if (resetStage === 'request') {
          const res = await api.requestReset(email);
          setInfoMessage(res.message);
          setResetStage('complete');
        } else {
          await api.completeReset({ email, resetCode, newPassword });
          setInfoMessage('Password updated. You can now sign in with your new password.');
          setMode('login');
          setResetStage('request');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-zinc-50 dark:bg-[#09090B] text-zinc-900 dark:text-zinc-100">
      <header className="flex items-center justify-between px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
        <ZappLogo />
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Toggle color theme"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-3.5 sm:px-4 py-6 sm:py-10">
        <div className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5 sm:p-7">
          <div className="mb-6">
            <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Musa Connect Yield · Independent AI Platform
            </p>
            <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              {mode === 'login'
                ? 'Sign in to Zapp AI'
                : mode === 'register'
                ? 'Create your Zapp AI account'
                : 'Reset your password'}
            </h1>
            <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
              {mode === 'login'
                ? 'Access your conversations, projects, documents, and South African intelligence workspace.'
                : mode === 'register'
                ? 'Your chat history, memory settings, and workspace files stay isolated to your account.'
                : 'Request a reset code or enter a code issued by your workspace administrator.'}
            </p>
          </div>

          <div className="mb-6 grid grid-cols-3 gap-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
                setInfoMessage('');
              }}
              className={`rounded-md py-2 text-xs font-medium transition-colors ${
                mode === 'login'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
                setInfoMessage('');
              }}
              className={`rounded-md py-2 text-xs font-medium transition-colors ${
                mode === 'register'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('reset');
                setError('');
                setInfoMessage('');
              }}
              className={`rounded-md py-2 text-xs font-medium transition-colors ${
                mode === 'reset'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              Reset Password
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {infoMessage && (
            <div className="mb-4 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/40 px-3.5 py-2.5 text-sm text-blue-800 dark:text-blue-200">
              {infoMessage}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Full name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Thabo Mokoena"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-base sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                Email address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.co.za"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-base sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>

            {mode !== 'reset' && (
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 pr-10 text-base sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            )}

            {mode === 'register' && !hasAdmin && (
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3.5 space-y-2.5">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={claimAdmin}
                    onChange={(e) => setClaimAdmin(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="text-xs text-zinc-700 dark:text-zinc-300">
                    <span className="font-semibold inline-flex items-center gap-1">
                      <ShieldCheck className="h-3.5 w-3.5 text-blue-500" />
                      Claim initial Administrator account
                    </span>
                    <span className="block text-zinc-500 dark:text-zinc-400 mt-0.5">
                      First-run setup: no administrator exists yet. Locks automatically once claimed.
                    </span>
                  </span>
                </label>

                {claimAdmin && requiresPasscode && (
                  <input
                    type="password"
                    required
                    value={adminPasscode}
                    onChange={(e) => setAdminPasscode(e.target.value)}
                    placeholder="Admin bootstrap passcode"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100"
                  />
                )}
              </div>
            )}

            {mode === 'reset' && resetStage === 'complete' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Reset code
                  </label>
                  <input
                    type="text"
                    required
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value)}
                    placeholder="Enter administrator-issued code"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    New password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100"
                  />
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-white transition-colors"
            >
              <span>
                {loading
                  ? 'Please wait...'
                  : mode === 'login'
                  ? 'Sign In'
                  : mode === 'register'
                  ? 'Create Account'
                  : resetStage === 'request'
                  ? 'Request Password Reset'
                  : 'Update Password'}
              </span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          {mode !== 'reset' && (
            <div className="mt-4 space-y-3">
              <div className="relative flex items-center justify-center">
                <div className="w-full border-t border-zinc-200 dark:border-zinc-800" />
                <span className="bg-white dark:bg-[#111114] px-2.5 text-[11px] uppercase tracking-wider text-zinc-400">
                  or
                </span>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleGoogleSignIn()}
                className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-zinc-800 dark:text-zinc-100 transition-colors"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>Continue with Google</span>
              </button>
            </div>
          )}

          {mode === 'reset' && (
            <div className="mt-4 text-center">
              <button
                type="button"
                onClick={() => setResetStage(resetStage === 'request' ? 'complete' : 'request')}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                {resetStage === 'request' ? 'Already have a reset code? Enter it' : 'Back to reset request'}
              </button>
            </div>
          )}
        </div>
      </main>

      <footer className="px-6 py-4 text-center text-xs text-zinc-500 dark:text-zinc-500 space-y-1">
        <p>Zapp AI · Developed by Musa Connect Yield (MCY), South Africa</p>
        <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
          Privacy notice: Prompts and attachments may be processed securely via external AI service providers to deliver responses, with account data isolated to your profile.
        </p>
      </footer>
    </div>
  );
}
