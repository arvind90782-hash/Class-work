import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  FileStack,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import type { AuthSessionResponse, SubjectRecord } from './types/classwork';
import { api } from './services/api';
import { signOutFirebase } from './services/firebase';
import { getTodayIstDate } from './utils/academicDate';
import { AdminPanelView } from './components/AdminPanelView';
import { AuthGate } from './components/AuthGate';
import { DailyWorkView } from './components/DailyWorkView';
import { DashboardView } from './components/DashboardView';
import { DigitalNotebookView } from './components/DigitalNotebookView';
import { SettingsView } from './components/SettingsView';
import { SubmissionsAndContributionsView } from './components/SubmissionsAndContributionsView';
import { UploadWorkView } from './components/UploadWorkView';
import { ToastContainer, type ToastMessage } from './components/ui/CommonUI';
import { SchoolEmblem } from './components/ui/SchoolEmblem';

type NavTab =
  | 'dashboard'
  | 'daily'
  | 'upload'
  | 'notebook'
  | 'submissions'
  | 'contributions'
  | 'admin'
  | 'settings';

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

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIstDate());

  // Cross-view contextual navigation handoffs
  const [dailySubjectFilter, setDailySubjectFilter] = useState<string>('');
  const [notebookSubjectId, setNotebookSubjectId] = useState<string>('');
  const [notebookTaskId, setNotebookTaskId] = useState<string>('');
  const [uploadContext, setUploadContext] = useState<{
    subjectId?: string;
    taskId?: string;
    date?: string;
  }>({});

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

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
      const msg = err instanceof Error ? err.message : 'Unable to reach Sangrah server';
      setSessionError(msg);
      pushToast('error', msg);
    } finally {
      setLoadingSession(false);
    }
  }, [pushToast, refreshSubjects]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  async function handleLogout() {
    await signOutFirebase();
    await api.logout();
    setMobileDrawerOpen(false);
    await refreshSession();
    setActiveTab('dashboard');
    pushToast('info', 'Signed out of संग्रह (Sangrah).');
  }

  function handleOpenSubjectDaily(subjectId: string) {
    setDailySubjectFilter(subjectId);
    setActiveTab('daily');
  }

  function handleOpenSubjectNotebook(subjectId: string) {
    setNotebookSubjectId(subjectId);
    setNotebookTaskId('');
    setActiveTab('notebook');
  }

  function handleOpenTaskInNotebook(taskId: string) {
    setNotebookTaskId(taskId);
    setActiveTab('notebook');
  }

  function handleUploadForTask(subjectId: string, taskId: string, academicDate: string) {
    setUploadContext({
      subjectId: subjectId || undefined,
      taskId: taskId || undefined,
      date: academicDate || selectedDate,
    });
    setActiveTab('upload');
  }

  if (loadingSession) {
    return (
      <div className="min-h-screen bg-[#FAF8F5] flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="mx-auto flex justify-center">
            <SchoolEmblem size="md" />
          </div>
          <p className="font-devanagari text-base font-bold text-[#603132]">संग्रह</p>
          <p className="text-xs font-medium text-[#6B5E58]">Loading Class 5E Digital Notebook…</p>
        </div>
      </div>
    );
  }

  function formatFriendlyConnectionError(raw: string | null): string {
    if (!raw) {
      return "We couldn't connect to the Class 5E archive server right now. You can retry or proceed directly to sign in.";
    }
    if (
      raw.includes('FUNCTION_INVOCATION_FAILED') ||
      raw.includes('500') ||
      raw.includes('Failed to fetch') ||
      raw.includes('NetworkError')
    ) {
      return 'The Class 5E notebook server is initializing or taking a moment to connect. Please tap Retry or Continue to Sign In.';
    }
    return raw;
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-[#FAF8F5] flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-[#E8E0D5] bg-white p-7 text-center space-y-4">
          <div className="mx-auto flex justify-center">
            <SchoolEmblem size="md" />
          </div>
          <h2 className="text-lg font-bold text-[#603132]">Connecting to संग्रह</h2>
          <p className="text-xs text-[#6B5E58] leading-relaxed">
            {formatFriendlyConnectionError(sessionError)}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setLoadingSession(true);
                refreshSession();
              }}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#603132] hover:bg-[#4A2526] rounded-lg transition-colors"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={() => {
                setSession(FALLBACK_DEFAULT_SESSION);
              }}
              className="px-4 py-2 text-xs font-medium text-[#4A3E3A] border border-[#E8E0D5] hover:bg-[#FAF8F5] rounded-lg transition-colors"
            >
              Continue to Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!session.authenticated || !session.user || session.user.status !== 'approved') {
    return (
      <>
        <AuthGate
          session={session}
          onAuthenticated={async () => {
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

  const user = session.user;
  const isOwner = user.role === 'owner';

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'daily', label: 'Daily Work', icon: <CalendarDays className="w-4 h-4" /> },
    { id: 'upload', label: 'Upload Work', icon: <Upload className="w-4 h-4" /> },
    { id: 'notebook', label: 'Digital Notebook', icon: <BookOpen className="w-4 h-4" /> },
    { id: 'submissions', label: 'All Submissions', icon: <FileStack className="w-4 h-4" /> },
    { id: 'contributions', label: 'My Contributions', icon: <UserCheck className="w-4 h-4" /> },
    ...(isOwner
      ? [{ id: 'admin' as NavTab, label: 'Admin Panel', icon: <ShieldCheck className="w-4 h-4" /> }]
      : []),
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  const activeNavLabel = navItems.find((n) => n.id === activeTab)?.label || 'Dashboard';

  return (
    <div className="min-h-screen bg-[#FAF8F5] flex flex-col lg:flex-row">
      {/* Desktop Left Sidebar — Official KVS Deep Maroon (#603132) & Gold (#D7B56D) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-[#603132] text-white">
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
                onClick={() => {
                  if (item.id === 'upload') setUploadContext({ date: selectedDate });
                  setActiveTab(item.id);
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
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white truncate">{user.display_name}</p>
            <p className="text-xs text-[#D7B56D] truncate">
              {isOwner ? 'Archive Owner · Class 5E' : `Class 5E · Roll ${user.roll_number}`}
            </p>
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

          <button
            type="button"
            onClick={() => {
              setUploadContext({ date: selectedDate });
              setActiveTab('upload');
            }}
            aria-label="Quick upload schoolwork"
            className="min-h-[36px] px-3 text-xs font-semibold text-white bg-[#603132] rounded-lg whitespace-nowrap shrink-0"
          >
            Upload
          </button>
        </div>
      </header>

      {/* Mobile Slide-Over Drawer for full 8-item Navigation */}
      {mobileDrawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="lg:hidden fixed inset-0 z-50 flex"
        >
          <div
            className="fixed inset-0 bg-[#2C1B1B]/55"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <div className="relative w-72 max-w-[82vw] bg-[#603132] text-white flex flex-col h-full z-10">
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
                    onClick={() => {
                      if (item.id === 'upload') setUploadContext({ date: selectedDate });
                      setActiveTab(item.id);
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
      <div className="flex-1 lg:pl-64 flex flex-col min-h-screen">
        {/* Desktop Top Contextual Bar */}
        <header className="hidden lg:flex items-center justify-between gap-8 px-8 py-3.5 bg-white border-b border-[#E8E0D5]">
          <div className="flex items-center gap-2.5 text-sm text-[#6B5E58] min-w-0">
            <span className="font-semibold text-[#603132] whitespace-nowrap">
              {session.classInfo.name}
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
                  setActiveTab('upload');
                }}
                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-[#603132] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#4A2526] transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Work</span>
              </button>
            ) : null}
          </div>
        </header>

        <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10">
          {activeTab === 'dashboard' ? (
            <DashboardView
              user={user}
              selectedDate={selectedDate}
              onChangeDate={setSelectedDate}
              onNavigate={(tab) => {
                if (tab === 'upload') setUploadContext({ date: selectedDate });
                setActiveTab(tab);
              }}
              onOpenSubjectDaily={handleOpenSubjectDaily}
              onOpenSubjectNotebook={handleOpenSubjectNotebook}
              onOpenTaskInNotebook={handleOpenTaskInNotebook}
            />
          ) : null}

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
                setActiveTab('notebook');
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
                setActiveTab('upload');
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
                setActiveTab('upload');
              }}
            />
          ) : null}

          {activeTab === 'admin' && isOwner ? (
            <AdminPanelView
              user={user}
              classInfo={session.classInfo}
              subjects={subjects}
              onRefreshSession={refreshSession}
              onRefreshSubjects={refreshSubjects}
              onToast={pushToast}
            />
          ) : null}

          {activeTab === 'settings' ? (
            <SettingsView session={session} onLogout={handleLogout} />
          ) : null}
        </main>
      </div>

      {/* Mobile Fixed Thumb-Zone Bottom Tab Bar (58px -> total sticky height ~110px = 13% of 844px) */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[58px] bg-white/95 backdrop-blur-sm border-t border-[#E8E0D5] grid grid-cols-5 items-center"
      >
        {(
          [
            ['dashboard', 'Home', <LayoutDashboard key="d" className="w-5 h-5" />],
            ['daily', 'Daily', <CalendarDays key="dy" className="w-5 h-5" />],
            ['upload', 'Upload', <Upload key="u" className="w-5 h-5" />],
            ['notebook', 'Notebook', <BookOpen key="n" className="w-5 h-5" />],
            [
              isOwner ? 'admin' : 'submissions',
              isOwner ? 'Admin' : 'All',
              isOwner ? (
                <ShieldCheck key="a" className="w-5 h-5" />
              ) : (
                <FileStack key="s" className="w-5 h-5" />
              ),
            ],
          ] as Array<[NavTab, string, React.ReactNode]>
        ).map(([id, label, icon]) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                if (id === 'upload') setUploadContext({ date: selectedDate });
                setActiveTab(id);
              }}
              className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                active ? 'text-[#603132] font-semibold' : 'text-[#6B5E58]'
              }`}
            >
              {icon}
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
