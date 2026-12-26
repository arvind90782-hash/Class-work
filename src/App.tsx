import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  FileStack,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Settings,
  ShieldCheck,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import type { AuthSessionResponse, SubjectRecord } from './types/classwork';
import { api, resolveApiUrl, setMemoryBearerToken } from './services/api';
import { signOutFirebase } from './services/firebase';
import { getTodayIstDate, isValidAcademicDate } from './utils/academicDate';
import { DEFAULT_LIVE_APP_CONFIG, mergeLiveAppConfig, type LiveAppConfig } from './utils/appConfig';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { SangrahFullScreenLoader, SangrahLoader, ToastContainer, UserAvatar, type ToastMessage } from './components/ui/CommonUI';
import { MobileBottomNav } from './components/ui/MobileBottomNav';
import { SchoolEmblem } from './components/ui/SchoolEmblem';
import { UpdateBanner } from './components/ui/UpdateBanner';

const AdminPanelView = lazy(() => import('./components/AdminPanelView').then((m) => ({ default: m.AdminPanelView })));
const DailyWorkView = lazy(() => import('./components/DailyWorkView').then((m) => ({ default: m.DailyWorkView })));
const DigitalNotebookView = lazy(() => import('./components/DigitalNotebookView').then((m) => ({ default: m.DigitalNotebookView })));
const FeedbackView = lazy(() => import('./components/FeedbackView').then((m) => ({ default: m.FeedbackView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const SubmissionsAndContributionsView = lazy(() =>
  import('./components/SubmissionsAndContributionsView').then((m) => ({ default: m.SubmissionsAndContributionsView }))
);
const UploadWorkView = lazy(() => import('./components/UploadWorkView').then((m) => ({ default: m.UploadWorkView })));

type NavTab =
  | 'dashboard'
  | 'daily'
  | 'upload'
  | 'notebook'
  | 'submissions'
  | 'contributions'
  | 'feedback'
  | 'admin'
  | 'settings';

const NAV_TABS: NavTab[] = [
  'dashboard', 'daily', 'upload', 'notebook', 'submissions', 'contributions', 'feedback', 'admin', 'settings',
];

function getRouteStateFromUrl(): {
  tab: NavTab;
  date: string | null;
  subject: string;
  task: string;
} {
  const pathSegment = window.location.pathname.replace(/^\/+|\/+$/g, '') as NavTab;
  const sp = new URLSearchParams(window.location.search);
  const legacySection = sp.get('section') as NavTab | null;
  const tab =
    pathSegment && NAV_TABS.includes(pathSegment)
      ? pathSegment
      : legacySection && NAV_TABS.includes(legacySection)
      ? legacySection
      : 'dashboard';
  const rawDate = sp.get('date') || '';
  const date = isValidAcademicDate(rawDate) ? rawDate : null;
  const subject = sp.get('subject') || '';
  const task = sp.get('task') || '';
  return { tab, date, subject, task };
}

function getInitialTab(): NavTab {
  return getRouteStateFromUrl().tab;
}

const FALLBACK_DEFAULT_SESSION: AuthSessionResponse = {
  authenticated: false,
  user: null,
  classInfo: {
    id: 'class-5e',
    name: 'Class 5E',
    description: 'Kendriya Vidyalaya New Cantt, Prayagraj',
    academic_year: '2026-27',
    timezone: 'Asia/Kolkata',
  },
  infrastructure: {
    mode: 'local_sqlite',
    supabaseConfigured: false,
    firebaseConfigured: false,
    firebaseProjectId: null,
    ownerBootstrapped: true,
    missingEnvVars: [],
    timezone: 'Asia/Kolkata',
  },
};

export default function App() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);

  const initialRoute = getRouteStateFromUrl();
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [sectionDirection, setSectionDirection] = useState<'forward' | 'backward'>('forward');
  const [selectedDate, setSelectedDate] = useState<string>(() => initialRoute.date || getTodayIstDate());

  // Cross-view contextual navigation handoffs
  const [dailySubjectFilter, setDailySubjectFilter] = useState<string>(() =>
    initialRoute.tab === 'daily' ? initialRoute.subject : ''
  );
  const [notebookSubjectId, setNotebookSubjectId] = useState<string>(() =>
    initialRoute.tab === 'notebook' ? initialRoute.subject : ''
  );
  const [notebookTaskId, setNotebookTaskId] = useState<string>(() =>
    initialRoute.tab === 'notebook' ? initialRoute.task : ''
  );
  const [uploadContext, setUploadContext] = useState<{
    subjectId?: string;
    taskId?: string;
    date?: string;
  }>(() =>
    initialRoute.tab === 'upload'
      ? {
          subjectId: initialRoute.subject || undefined,
          taskId: initialRoute.task || undefined,
          date: initialRoute.date || undefined,
        }
      : {}
  );

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [appConfig, setAppConfig] = useState<LiveAppConfig>(DEFAULT_LIVE_APP_CONFIG);

  const refreshAppConfig = useCallback(async () => {
    try {
      const res = await api.getAppConfig();
      const merged = mergeLiveAppConfig(res.config);
      setAppConfig(merged);
      try {
        if (!localStorage.getItem('sangrah_ui_theme')) {
          document.documentElement.dataset.theme = merged.default_theme;
        }
      } catch {
        // ignore storage errors
      }
    } catch {
      // keep current config silently when offline
    }
  }, []);

  useEffect(() => {
    void refreshAppConfig();
    const interval = setInterval(() => void refreshAppConfig(), 30_000);
    const onFocus = () => void refreshAppConfig();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshAppConfig]);

  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem('sangrah_ui_theme') || 'classic';
      document.documentElement.dataset.theme = savedTheme;
    } catch {
      // ignore storage errors
    }
  }, []);

  const navigateToTab = useCallback(
    (
      tab: NavTab,
      params?: { date?: string; subject?: string; task?: string; mode?: string; adminTab?: string; replace?: boolean }
    ) => {
      if (tab !== activeTab) {
        setSectionDirection(NAV_TABS.indexOf(tab) >= NAV_TABS.indexOf(activeTab) ? 'forward' : 'backward');
      }
      setActiveTab(tab);
      const url = new URL(window.location.href);
      url.pathname = tab === 'dashboard' ? '/' : `/${tab}`;
      url.search = '';
      if (params?.date) url.searchParams.set('date', params.date);
      if (params?.subject) url.searchParams.set('subject', params.subject);
      if (params?.task) url.searchParams.set('task', params.task);
      if (params?.mode) url.searchParams.set('mode', params.mode);
      if (params?.adminTab) url.searchParams.set('tab', params.adminTab);
      const targetUrl = `${url.pathname}${url.search}${url.hash}`;
      if (params?.replace) {
        window.history.replaceState({}, '', targetUrl);
      } else {
        window.history.pushState({}, '', targetUrl);
      }
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    },
    [activeTab]
  );

  useEffect(() => {
    const syncTabFromUrl = () => {
      const next = getRouteStateFromUrl();
      setSectionDirection(NAV_TABS.indexOf(next.tab) >= NAV_TABS.indexOf(activeTab) ? 'forward' : 'backward');
      setActiveTab(next.tab);
      if (next.date) setSelectedDate(next.date);
      if (next.tab === 'daily') setDailySubjectFilter(next.subject);
      if (next.tab === 'notebook') {
        setNotebookSubjectId(next.subject);
        setNotebookTaskId(next.task);
      }
      if (next.tab === 'upload') {
        setUploadContext({
          subjectId: next.subject || undefined,
          taskId: next.task || undefined,
          date: next.date || undefined,
        });
      }
    };
    window.addEventListener('popstate', syncTabFromUrl);
    return () => window.removeEventListener('popstate', syncTabFromUrl);
  }, [activeTab]);

  const pushToast = useCallback((type: 'success' | 'error' | 'info', text: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const refreshSubjects = useCallback(async () => {
    try {
      const res = await api.getSubjects();
      setSubjects(res.subjects);
    } catch {
      setSubjects([]);
    }
  }, []);

  const refreshSession = useCallback(async () => {
    setSessionError(null);
    try {
      const res = await api.getSession();
      setSession(res);
      if (res.authenticated && res.user?.status === 'approved') {
        await refreshSubjects();
      } else {
        setSubjects([]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Class 5E notebook server initializing';
      setSessionError(msg);
      // Preserve an existing authenticated session across transient mobile wakeups;
      // only fall back to guest session if there was no authenticated session yet.
      setSession((prev) => (prev?.authenticated ? prev : FALLBACK_DEFAULT_SESSION));
    } finally {
      setLoadingSession(false);
    }
  }, [refreshSubjects]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    const handleExpiredSession = async () => {
      setMemoryBearerToken(null);
      await api.logout().catch(() => undefined);
      await signOutFirebase().catch(() => undefined);
      navigateToTab('dashboard');
      await refreshSession();
      pushToast('info', 'Your sign-in expired. Please sign in again.');
    };
    window.addEventListener('classwork:session-expired', handleExpiredSession);
    return () => window.removeEventListener('classwork:session-expired', handleExpiredSession);
  }, [pushToast, refreshSession]);

  async function handleLogout() {
    setMemoryBearerToken(null);
    try {
      localStorage.removeItem('sangrah_cached_session_v2');
      localStorage.removeItem('sangrah_native_token');
    } catch {
      // ignore storage errors
    }
    await signOutFirebase().catch(() => undefined);
    await api.logout().catch(() => undefined);
    setSession(FALLBACK_DEFAULT_SESSION);
    setSubjects([]);
    setMobileDrawerOpen(false);
    await refreshSession();
    navigateToTab('dashboard');
    pushToast('info', 'Signed out of संग्रह (Sangrah).');
  }

  function handleOpenSubjectDaily(subjectId: string) {
    setDailySubjectFilter(subjectId);
    navigateToTab('daily', { date: selectedDate, subject: subjectId });
  }

  function handleOpenSubjectNotebook(subjectId: string) {
    setNotebookSubjectId(subjectId);
    setNotebookTaskId('');
    navigateToTab('notebook', { subject: subjectId });
  }

  function handleOpenTaskInNotebook(taskId: string) {
    setNotebookTaskId(taskId);
    navigateToTab('notebook', { task: taskId });
  }

  function handleUploadForTask(subjectId: string, taskId: string, academicDate: string) {
    const nextDate = academicDate || selectedDate;
    setUploadContext({
      subjectId: subjectId || undefined,
      taskId: taskId || undefined,
      date: nextDate,
    });
    navigateToTab('upload', {
      subject: subjectId || undefined,
      task: taskId || undefined,
      date: nextDate,
    });
  }

  useEffect(() => {
    if (session?.authenticated && session.user?.role !== 'owner' && activeTab === 'admin') {
      navigateToTab('dashboard', { replace: true });
      pushToast('info', 'Owner authorization required for Admin Panel.');
    }
  }, [session, activeTab, navigateToTab, pushToast]);

  if (loadingSession) {
    return (
      <SangrahFullScreenLoader
        logo={<SchoolEmblem size="md" />}
        subtitle="लोड हो रहा है · Opening Class 5E Digital Notebook…"
      />
    );
  }

  const activeSession = session || FALLBACK_DEFAULT_SESSION;

  if (!activeSession.authenticated || !activeSession.user || activeSession.user.status !== 'approved') {
    return (
      <>
        <AuthGate
          session={activeSession}
          sessionError={sessionError}
          onAuthenticated={async (_user, token) => {
            setMemoryBearerToken(token);
            await refreshSession();
          }}
          onRefreshSession={refreshSession}
        />
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      </>
    );
  }

  const user = activeSession.user;
  const isOwner = user.role === 'owner';

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Home', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'upload', label: 'Upload Work', icon: <Upload className="w-4 h-4" /> },
    { id: 'notebook', label: 'Digital Notebook', icon: <BookOpen className="w-4 h-4" /> },
    { id: 'submissions', label: 'All Uploads', icon: <FileStack className="w-4 h-4" /> },
    { id: 'contributions', label: 'My Uploads', icon: <UserCheck className="w-4 h-4" /> },
    { id: 'feedback', label: 'Feedback', icon: <MessageSquare className="w-4 h-4" /> },
    ...(isOwner
      ? [{ id: 'admin' as NavTab, label: 'Admin Panel', icon: <ShieldCheck className="w-4 h-4" /> }]
      : []),
    { id: 'settings', label: 'Profile & Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  const activeNavLabel = navItems.find((n) => n.id === activeTab)?.label || 'Home';

  return (
    <div className="min-h-screen bg-[var(--sangrah-canvas,#FAF8F5)] flex flex-col lg:flex-row">
      {/* Desktop Left Sidebar — Official KVS Deep Maroon & Gold */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-[var(--sangrah-primary,#603132)] text-white border-r-[1.5px] border-[#1E1414]">
        <div className="kvs-tricolour-rule shrink-0" />
        <div className="px-5 py-4 border-b border-white/12 flex items-center gap-3">
          <SchoolEmblem size="sm" />
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="font-devanagari text-lg font-bold tracking-tight text-white leading-none">
                संग्रह
              </span>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#D7B56D]">
                Sangrah
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[#F4E6CA]/85 truncate">
              KV New Cantt · Class 5E
            </p>
          </div>
        </div>

        <nav aria-label="Main navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  if (item.id === 'upload') setUploadContext({ date: selectedDate });
                  navigateToTab(item.id);
                }}
                className={`w-full min-h-[42px] flex items-center gap-3 px-3.5 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#D7B56D]/20 text-white border border-[#D7B56D]/40'
                    : 'text-[#F5EAE6]/80 hover:bg-white/10 hover:text-white border border-transparent'
                }`}
              >
                <span className={active ? 'text-[#D7B56D]' : 'text-[#F5EAE6]/70'}>{item.icon}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/12 space-y-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <UserAvatar
              name={user.display_name}
              photoUrl={user.profile_photo_url ? resolveApiUrl(user.profile_photo_url) : null}
              size="sm"
              className="border-white/70"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white truncate">{user.display_name}</p>
              <p className="text-xs text-[#D7B56D] truncate">
                {isOwner ? 'Archive Owner · Class 5E' : `Class 5E · Roll ${user.roll_number}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full min-h-[38px] inline-flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/18 px-3 py-1.5 text-xs font-medium text-white transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
          <p className="text-[10px] text-white/55 leading-snug">
            Student-built Class 5E archive · Not an official KVS portal
          </p>
        </div>
      </aside>

      {/* Mobile Compact Top Header (52px) */}
      <header className="lg:hidden sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-[#E8E0D5]">
        <div className="kvs-tricolour-rule" />
        <div className="h-[50px] px-4 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="min-h-[44px] min-w-[44px] -ml-2 inline-flex items-center justify-center text-[#603132]"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <span className="font-devanagari text-base font-bold text-[#603132] whitespace-nowrap">
              संग्रह
            </span>
            <span className="text-[#D7B56D]" aria-hidden="true">·</span>
            <span className="text-sm font-semibold text-[#2C1B1B] truncate">
              {activeNavLabel}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isOwner ? (
              <button
                type="button"
                onClick={() => navigateToTab('admin')}
                className={`min-h-[34px] px-2.5 text-xs font-bold rounded-full border-[1.5px] border-[#1E1414] inline-flex items-center gap-1 shadow-[1.5px_1.5px_0px_#1E1414] ${
                  activeTab === 'admin' ? 'bg-[#FF9939] text-[#1E1414]' : 'bg-[#D7B56D] text-[#1E1414]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Admin</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setUploadContext({ date: selectedDate });
                navigateToTab('upload');
              }}
              aria-label="Quick upload schoolwork"
              className="min-h-[36px] px-3 text-xs font-semibold text-white bg-[var(--sangrah-primary,#603132)] rounded-full border-[1.5px] border-[#1E1414] shadow-[1.5px_1.5px_0px_#1E1414] whitespace-nowrap shrink-0"
            >
              Upload
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Slide-Over Drawer for full 8-item Navigation */}
      {mobileDrawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="lg:hidden fixed inset-0 z-50 flex drawer-arrive"
        >
          <div
            className="fixed inset-0 bg-[#2C1B1B]/55"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <div className="relative w-72 max-w-[82vw] bg-[#603132] text-white flex flex-col h-full z-10 drawer-panel-arrive">
            <div className="kvs-tricolour-rule shrink-0" />
            <div className="px-4 py-3.5 border-b border-white/12 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <SchoolEmblem size="sm" />
                <div className="min-w-0">
                  <p className="font-devanagari text-base font-bold leading-tight">संग्रह</p>
                  <p className="text-[11px] text-[#D7B56D] truncate">Class 5E · 1st Shift</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="min-h-[44px] min-w-[44px] -mr-2 inline-flex items-center justify-center text-white/75 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      if (item.id === 'upload') setUploadContext({ date: selectedDate });
                      navigateToTab(item.id);
                      setMobileDrawerOpen(false);
                    }}
                    className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 py-2 rounded-lg text-sm font-medium ${
                      active
                        ? 'bg-[#D7B56D]/20 text-white border border-[#D7B56D]/40'
                        : 'text-[#F5EAE6]/80 hover:bg-white/10'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-white/12 space-y-3">
              <div>
                <p className="text-sm font-semibold">{user.display_name}</p>
                <p className="text-xs text-[#D7B56D]">
                  {isOwner ? 'Archive Owner' : `Class 5E · Roll ${user.roll_number}`}
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-lg bg-white/12 text-xs font-medium text-white"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Content Canvas */}
      <div className="flex-1 min-w-0 max-w-full overflow-x-clip lg:pl-64 flex flex-col min-h-screen">
        {/* Desktop Top Contextual Bar */}
        <header className="hidden lg:flex items-center justify-between gap-8 px-8 py-3.5 bg-white border-b border-[#E8E0D5]">
          <div className="flex items-center gap-2.5 text-sm text-[#6B5E58] min-w-0">
            <span className="font-semibold text-[#603132] whitespace-nowrap">
              {activeSession.classInfo.name}
            </span>
            <span className="text-[#D7B56D]" aria-hidden="true">/</span>
            <span className="whitespace-nowrap">{activeNavLabel}</span>
            <span className="text-[#E8E0D5] hidden xl:inline" aria-hidden="true">·</span>
            <span className="font-devanagari text-xs text-[#6B5E58] hidden xl:inline truncate">
              क्लास का काम, संग्रह के नाम!
            </span>
          </div>

          <div className="flex items-center gap-4 text-xs text-[#6B5E58]">
            <span className="whitespace-nowrap">
              {user.display_name} ({isOwner ? 'Owner' : `Roll ${user.roll_number}`})
            </span>
            {activeTab !== 'upload' ? (
              <button
                type="button"
                onClick={() => {
                  setUploadContext({ date: selectedDate });
                  navigateToTab('upload');
                }}
                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-[#603132] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#4A2526] transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Work</span>
              </button>
            ) : null}
          </div>
        </header>

        {/* Subtle Testing / Beta Notice Banner (Portal & App only) */}
        <div className="bg-[#FFF4E0] border-b border-[#E6C992] px-4 py-1.5 text-center text-[11px] font-semibold text-[#6E3D07] flex items-center justify-center gap-2">
          <span className="inline-flex items-center rounded-full bg-[#B45309] px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-white">
            Beta · Testing
          </span>
          <span>Sangrah is currently in testing — please report any issues in Feedback.</span>
        </div>

        <UpdateBanner config={appConfig} isNativeApp={false} />

        <main className="flex-1 min-w-0 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-28 lg:pb-10 overflow-x-clip">
          <div key={activeTab} className="section-enter min-w-0 w-full max-w-full" data-section={activeTab} data-direction={sectionDirection}>
          {activeTab === 'dashboard' ? (
            <DashboardView
              user={user}
              selectedDate={selectedDate}
              appConfig={appConfig}
              onChangeDate={setSelectedDate}
              onNavigate={(tab) => {
                if (tab === 'upload') setUploadContext({ date: selectedDate });
                navigateToTab(tab);
              }}
              onOpenSubjectDaily={handleOpenSubjectDaily}
              onOpenSubjectNotebook={handleOpenSubjectNotebook}
              onOpenTaskInNotebook={handleOpenTaskInNotebook}
            />
          ) : (
            <Suspense
              fallback={<SangrahLoader label="Loading section…" />}
            >
              {activeTab === 'daily' ? (
                <DailyWorkView
                  user={user}
                  subjects={subjects}
                  selectedDate={selectedDate}
                  initialSubjectFilter={dailySubjectFilter}
                  onChangeDate={setSelectedDate}
                  onToast={pushToast}
                  onUploadForTask={handleUploadForTask}
                  onOpenInNotebook={handleOpenTaskInNotebook}
                />
              ) : null}

              {activeTab === 'upload' ? (
                <UploadWorkView
                  subjects={subjects}
                  initialSubjectId={uploadContext.subjectId}
                  initialTaskId={uploadContext.taskId}
                  initialDate={uploadContext.date || selectedDate}
                  onToast={pushToast}
                  onUploadComplete={(taskId: string, academicDate: string) => {
                    setSelectedDate(academicDate);
                    setNotebookTaskId(taskId);
                    setUploadContext({});
                    navigateToTab('notebook');
                  }}
                />
              ) : null}

              {activeTab === 'notebook' ? (
                <DigitalNotebookView
                  user={user}
                  subjects={subjects}
                  initialSubjectId={notebookSubjectId}
                  initialTaskId={notebookTaskId}
                  onToast={pushToast}
                  onUploadForTask={handleUploadForTask}
                />
              ) : null}

              {activeTab === 'submissions' ? (
                <SubmissionsAndContributionsView
                  mode="all"
                  user={user}
                  subjects={subjects}
                  onToast={pushToast}
                  onOpenInNotebook={handleOpenTaskInNotebook}
                  onGoUpload={() => {
                    setUploadContext({ date: selectedDate });
                    navigateToTab('upload');
                  }}
                />
              ) : null}

              {activeTab === 'contributions' ? (
                <SubmissionsAndContributionsView
                  mode="mine"
                  user={user}
                  subjects={subjects}
                  onToast={pushToast}
                  onOpenInNotebook={handleOpenTaskInNotebook}
                  onGoUpload={() => {
                    setUploadContext({ date: selectedDate });
                    navigateToTab('upload');
                  }}
                />
              ) : null}

              {activeTab === 'feedback' ? (
                <FeedbackView user={user} subjects={subjects} onToast={pushToast} />
              ) : null}

              {activeTab === 'admin' && isOwner ? (
                <AdminPanelView
                  user={user}
                  classInfo={activeSession.classInfo}
                  subjects={subjects}
                  appConfig={appConfig}
                  onConfigSaved={(next) => setAppConfig(next)}
                  onRefreshSession={refreshSession}
                  onRefreshSubjects={refreshSubjects}
                  onOpenTaskInNotebook={handleOpenTaskInNotebook}
                  onToast={pushToast}
                />
              ) : null}

              {activeTab === 'settings' ? (
                <SettingsView session={activeSession} onLogout={handleLogout} onRefreshSession={refreshSession} />
              ) : null}
            </Suspense>
          )}
          </div>
        </main>
      </div>

      {/* Dribbble 22046507 Animated Mobile Bottom Navigation Bar */}
      <MobileBottomNav
        activeTab={activeTab}
        onSelect={(tab) => {
          if (tab === 'upload') setUploadContext({ date: selectedDate });
          navigateToTab(tab);
        }}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
