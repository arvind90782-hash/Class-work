import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Award,
  CalendarDays,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  FolderOpen,
  Sparkles,
  Trophy,
  Upload,
} from 'lucide-react';
import type { DashboardSummary, ScoreboardEntry, StudentProfile } from '../types/classwork';
import emptyArchiveBooks from '../assets/images/empty_archive_books_1796037651926.jpg';
import kvsCampusHero from '../assets/images/kvs_campus_hero_1796037651996.jpg';
import studentNotebookDesk from '../assets/images/student_notebook_desk_1796037650764.jpg';
import userSchoolHero from '../assets/images/user_school_hero.png';
import userDashboardUpload from '../assets/images/user_dashboard_upload.webp';
import coverEng from '../assets/subjects/eng.jpg';
import coverEvs from '../assets/subjects/evs.jpg';
import coverMat from '../assets/subjects/mat.jpg';
import coverCmp from '../assets/subjects/cmp.jpg';
import { api, resolveApiUrl } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { formatBytes } from '../utils/notebookRules';
import { DateNavigator, EmptyState, UserAvatar } from './ui/CommonUI';
import { NotebookCarousel, type CarouselCardItem } from './ui/NotebookCarousel';
import { SchoolEmblem } from './ui/SchoolEmblem';
import { DEFAULT_LIVE_APP_CONFIG, type LiveAppConfig } from '../utils/appConfig';

function getSubjectCoverImage(code: string): string {
  switch (code.toUpperCase()) {
    case 'ENG':
      return coverEng;
    case 'EVS':
      return coverEvs;
    case 'HIN':
      return studentNotebookDesk;
    case 'MAT':
      return coverMat;
    case 'CMP':
      return coverCmp;
    case 'MUS':
      return kvsCampusHero;
    default:
      return emptyArchiveBooks;
  }
}

function readCachedDashboard(date: string): DashboardSummary | null {
  try {
    const raw = localStorage.getItem(`sangrah_dash_v2_${date}`);
    return raw ? (JSON.parse(raw) as DashboardSummary) : null;
  } catch {
    return null;
  }
}

export function DashboardView({
  user,
  selectedDate,
  appConfig,
  onChangeDate,
  onNavigate,
  onOpenSubjectDaily,
  onOpenSubjectNotebook,
  onOpenTaskInNotebook,
}: {
  user: StudentProfile;
  selectedDate: string;
  appConfig?: LiveAppConfig;
  onChangeDate: (date: string) => void;
  onNavigate: (tab: 'daily' | 'upload' | 'notebook' | 'submissions' | 'admin') => void;
  onOpenSubjectDaily: (subjectId: string) => void;
  onOpenSubjectNotebook: (subjectId: string) => void;
  onOpenTaskInNotebook: (taskId: string) => void;
}) {
  const cfg = appConfig ?? DEFAULT_LIVE_APP_CONFIG;
  const isOwner = user.role === 'owner';
  const [summary, setSummary] = useState<DashboardSummary | null>(() => readCachedDashboard(selectedDate));
  const [scoreboard, setScoreboard] = useState<ScoreboardEntry[]>([]);
  const [showAllScoreboard, setShowAllScoreboard] = useState(false);
  const [loading, setLoading] = useState(() => !readCachedDashboard(selectedDate));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .listScoreboard()
      .then((res) => {
        if (active) setScoreboard(res.scoreboard ?? []);
      })
      .catch(() => {
        // scoreboard falls back silently if offline
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const cached = readCachedDashboard(selectedDate);
    if (cached) {
      setSummary(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);

    api
      .getDashboard(selectedDate)
      .then((data) => {
        if (!active) return;
        setSummary(data);
        try {
          localStorage.setItem(`sangrah_dash_v2_${selectedDate}`, JSON.stringify(data));
        } catch {
          // ignore storage quota
        }
      })
      .catch((err) => {
        if (!active) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : 'Unable to refresh dashboard right now.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedDate]);

  const firstName = (user.display_name || 'Student').trim().split(/\s+/)[0];

  return (
    <div className="space-y-4">
      {/* Compact Native App Hero Card — Soft Neobrutalism Bento */}
      <section className="relative rounded-[22px] overflow-hidden bg-[var(--sangrah-primary,#603132)] text-white border-[1.5px] border-[#1E1414] shadow-[3px_3px_0px_#1E1414]">
        <img
          src={cfg.hero_banner_url || userSchoolHero}
          alt="Kendriya Vidyalaya New Cantt Prayagraj school entrance facade"
          className="absolute inset-0 w-full h-full object-cover opacity-20 mix-blend-luminosity pointer-events-none"
        />
        <div className="relative p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <UserAvatar
                name={user.display_name}
                photoUrl={user.profile_photo_url ? resolveApiUrl(user.profile_photo_url) : null}
                size="lg"
                className="border-white/80 shadow-[2px_2px_0px_rgba(0,0,0,0.35)]"
              />
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#D7B56D]">
                  {cfg.brand_subtitle}
                </p>
                <h1 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                  {cfg.hero_greeting_prefix} {firstName}
                </h1>
                <p className="font-devanagari text-[11px] text-[#F5EAE6]/85">
                  {cfg.hero_tagline}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {cfg.logo_url ? (
                <img src={cfg.logo_url} alt={cfg.brand_name} className="w-7 h-7 rounded-full object-cover border border-[#D7B56D]" />
              ) : (
                <SchoolEmblem size="sm" />
              )}
              <span className="hidden sm:inline-flex rounded-full bg-white/15 border border-[#D7B56D]/60 px-2.5 py-0.5 text-[10px] font-bold text-[#D7B56D]">
                {isOwner ? 'Owner' : `Roll ${user.roll_number}`}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="bg-[#FFFDF9] text-[#1E1414] rounded-full px-1.5 py-0.5 border-[1.5px] border-[#1E1414] shadow-[2px_2px_0px_#1E1414] max-w-full overflow-x-auto no-scrollbar">
              <DateNavigator date={selectedDate} onChange={onChangeDate} label="Dashboard academic date" />
            </div>
            {cfg.visibility.show_upload_button ? (
              <button
                type="button"
                onClick={() => onNavigate('upload')}
                className="bento-btn min-h-[38px] inline-flex items-center gap-1.5 bg-[#D7B56D] px-4 py-1.5 text-xs text-[#1E1414]"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{cfg.labels.upload_button}</span>
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Live Custom Home Sections / Notices added by Admin */}
      {cfg.custom_sections.filter((s) => s.enabled).map((sec) => (
        <section
          key={sec.id}
          className="bento-card p-4 flex flex-col sm:flex-row items-start sm:items-center gap-3"
          style={{ backgroundColor: sec.bg_color || '#FBF6EA' }}
        >
          {sec.image_url ? (
            <img
              src={sec.image_url}
              alt={sec.title}
              className="w-full sm:w-28 h-28 rounded-2xl object-cover border-[1.5px] border-[#1E1414] shrink-0"
            />
          ) : null}
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="font-display text-sm sm:text-base font-bold text-[#1E1414]">{sec.title}</h2>
            <p className="text-xs text-[#4A3634] leading-relaxed">{sec.body}</p>
            {sec.button_label && sec.button_url ? (
              <a
                href={sec.button_url}
                target={sec.button_url.startsWith('http') ? '_blank' : undefined}
                rel={sec.button_url.startsWith('http') ? 'noopener noreferrer' : undefined}
                className="bento-btn mt-1.5 inline-flex items-center gap-1 bg-[var(--sangrah-primary,#603132)] text-white px-3.5 py-1.5 text-xs"
              >
                <span>{sec.button_label}</span>
                <ArrowRight className="w-3 h-3" />
              </a>
            ) : null}
          </div>
        </section>
      ))}

      {error ? (
        <div role="alert" className="bento-card-soft bg-red-50 px-4 py-3 text-xs font-bold text-red-900">
          {error}
        </div>
      ) : null}

      {/* Bento 2x2 / 4-col Stat Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {loading || !summary ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="bento-card p-3.5 animate-pulse">
              <div className="h-3 w-16 bg-[#EFE8DD] rounded" />
              <div className="mt-2.5 h-5 w-8 bg-[#EFE8DD] rounded" />
            </div>
          ))
        ) : (
          <>
            <button
              type="button"
              onClick={() => onNavigate('daily')}
              className="bento-card text-left p-3.5 bg-[#FBF6EA] active:translate-x-[2px] active:translate-y-[2px]"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-bold text-[#4A3634] truncate">Today&apos;s Lessons</span>
                <span className="w-7 h-7 rounded-xl bg-[#FFFDF9] border-[1.5px] border-[#1E1414] text-[#603132] inline-flex items-center justify-center shrink-0">
                  <CalendarDays className="w-3.5 h-3.5" />
                </span>
              </div>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#1E1414] tabular-nums">
                {summary.todayTaskCount}
              </p>
              <p className="mt-0.5 text-[10px] font-semibold text-[#6B5E58] truncate">{formatAcademicDate(selectedDate)}</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('notebook')}
              className="bento-card text-left p-3.5 bg-[#E6E0F8] active:translate-x-[2px] active:translate-y-[2px]"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-bold text-[#2D2246] truncate">Waiting Check</span>
                <span className="w-7 h-7 rounded-xl bg-[#FFFDF9] border-[1.5px] border-[#1E1414] text-[#523A78] inline-flex items-center justify-center shrink-0">
                  <Clock className="w-3.5 h-3.5" />
                </span>
              </div>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#1E1414] tabular-nums">
                {summary.pendingReviewCount}
              </p>
              <p className="mt-0.5 text-[10px] font-semibold text-[#473869]">Being reviewed</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('notebook')}
              className="bento-card text-left p-3.5 bg-[#FFFDF9] active:translate-x-[2px] active:translate-y-[2px]"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-bold text-[#4A3634] truncate">Pages Needed</span>
                <span className="w-7 h-7 rounded-xl bg-[#FFE6C9] border-[1.5px] border-[#1E1414] text-[#9A3412] inline-flex items-center justify-center shrink-0">
                  <Sparkles className="w-3.5 h-3.5" />
                </span>
              </div>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#1E1414] tabular-nums">
                {summary.missingNotebookPagesCount}
              </p>
              <p className="mt-0.5 text-[10px] font-semibold text-[#6B5E58]">Not uploaded yet</p>
            </button>

            <button
              type="button"
              onClick={() =>
                isOwner && (summary.pendingStudentsCount > 0 || summary.openReportsCount > 0)
                  ? onNavigate('admin')
                  : onNavigate('notebook')
              }
              className="bento-card text-left p-3.5 bg-[#D9F2D0] active:translate-x-[2px] active:translate-y-[2px]"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-bold text-[#123E10] truncate">
                  {isOwner ? 'Pending Requests' : 'Ready PDFs'}
                </span>
                <span className="w-7 h-7 rounded-xl bg-[#FFFDF9] border-[1.5px] border-[#1E1414] text-[#128807] inline-flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                </span>
              </div>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#123E10] tabular-nums">
                {isOwner
                  ? summary.pendingStudentsCount + summary.openReportsCount
                  : summary.recentPdfs.length}
              </p>
              <p className="mt-0.5 text-[10px] font-semibold text-[#1E5619] truncate">
                {isOwner
                  ? `${summary.pendingStudentsCount} join · ${summary.openReportsCount} reports`
                  : 'Download & revise'}
              </p>
            </button>
          </>
        )}
      </div>

      {/* Dribbble 21820967 Animated Horizontal Subject Carousel — Class 5E Notebooks */}
      <section aria-labelledby="subjects-heading" className="bento-card bg-[#FFFDF9] p-4 space-y-3 overflow-hidden">
        <div className="flex items-center justify-between px-0.5">
          <div>
            <h2 id="subjects-heading" className="font-display text-base font-bold text-[#1E1414]">
              Class 5E Notebooks
            </h2>
            <p className="text-[11px] font-medium text-[#6B5E58]">Swipe and tap any notebook to open pages</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('notebook')}
            className="bento-pill px-3 py-1 bg-[#FBF6EA] text-[11px] font-bold text-[#1E1414] inline-flex items-center gap-1"
          >
            <span>Open All</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>

        {(summary?.subjects ?? []).length > 0 ? (
          <NotebookCarousel
            activeWidth={240}
            inactiveWidth={145}
            cardHeight={218}
            gap={9}
            borderRadius={24}
            items={(summary?.subjects ?? []).map(
              (subj): CarouselCardItem => ({
                id: subj.id,
                title: subj.short_name || subj.name,
                subtitle: `${subj.totalTaskCount} ${subj.totalTaskCount === 1 ? 'chapter' : 'chapters'}${
                  subj.missingPagesCount > 0 ? ` · ${subj.missingPagesCount} missing` : ''
                }`,
                badge: `${subj.finalisedTaskCount} ready`,
                imageSrc: cfg.subject_covers[subj.code] || getSubjectCoverImage(subj.code),
                onSelect: () => onOpenSubjectNotebook(subj.id),
                onSecondaryAction: () => onOpenSubjectDaily(subj.id),
                secondaryLabel: 'Daily',
              })
            )}
          />
        ) : (
          <div className="h-[218px] rounded-[24px] bg-[#FAF8F5] border-[1.5px] border-dashed border-[#D8CBB8] animate-pulse" />
        )}
      </section>

      {/* Class 5E Student Scoreboard — Privacy-Safe Public Ranks */}
      {cfg.visibility.show_scoreboard && scoreboard.length > 0 ? (
        <section aria-labelledby="scoreboard-heading" className="bento-card bg-[#FFFDF9] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-8 h-8 rounded-xl bg-[#FFE6C9] border-[1.5px] border-[#1E1414] text-[#9A3412] inline-flex items-center justify-center shrink-0">
                <Trophy className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <h2 id="scoreboard-heading" className="font-display text-base font-bold text-[#1E1414] truncate">
                  Class 5E Scoreboard
                </h2>
                <p className="text-[11px] font-medium text-[#6B5E58]">Top neat notebook contributors</p>
              </div>
            </div>
            {scoreboard.length > 5 ? (
              <button
                type="button"
                onClick={() => setShowAllScoreboard((v) => !v)}
                className="bento-pill px-3 py-1 bg-[#E6E0F8] text-[11px] font-bold text-[#1E1414]"
              >
                {showAllScoreboard ? 'Show Top 5' : `See All (${scoreboard.length})`}
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {(showAllScoreboard ? scoreboard : scoreboard.slice(0, 5)).map((entry) => {
              const isMe = entry.student_id === user.id;
              const rankBg =
                entry.rank === 1
                  ? 'bg-[#FDE68A]'
                  : entry.rank === 2
                    ? 'bg-[#E5E7EB]'
                    : entry.rank === 3
                      ? 'bg-[#FED7AA]'
                      : 'bg-[#FAF8F5]';
              return (
                <div
                  key={entry.student_id}
                  className={`rounded-2xl border-[1.5px] border-[#1E1414] px-3 py-2.5 flex items-center justify-between gap-2.5 ${
                    isMe ? 'bg-[#D9F2D0] shadow-[2px_2px_0px_#1E1414]' : 'bg-[#FFFDF9]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-full border-[1.5px] border-[#1E1414] text-xs font-bold text-[#1E1414] inline-flex items-center justify-center shrink-0 tabular-nums ${rankBg}`}
                    >
                      #{entry.rank}
                    </span>
                    {entry.profile_photo_url ? (
                      <img
                        src={resolveApiUrl(entry.profile_photo_url)}
                        alt={entry.public_name}
                        className="w-8 h-8 rounded-full object-cover border-[1.5px] border-[#1E1414] shrink-0"
                      />
                    ) : (
                      <span className="w-8 h-8 rounded-full bg-[#E6E0F8] border-[1.5px] border-[#1E1414] text-xs font-bold text-[#1E1414] inline-flex items-center justify-center shrink-0">
                        {entry.public_name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#1E1414] truncate">
                        {entry.public_name} {isMe ? '(You)' : ''}
                      </p>
                      <p className="text-[10px] font-medium text-[#6B5E58] truncate tabular-nums">
                        {entry.approved_pages_count} approved pages
                        {entry.badge_title ? ` · ${entry.badge_title}` : ''}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[#FFFDF9] border border-[#1E1414] px-2 py-0.5 text-[11px] font-bold text-[#128807] tabular-nums">
                    <Award className="w-3 h-3 text-[#FF9939]" />
                    {entry.score_points}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Compact Campus Upload Card */}
      {cfg.visibility.show_campus_banner ? (
      <section className="bento-card bg-[#FFFDF9] overflow-hidden flex flex-col sm:flex-row items-stretch">
        <div className="sm:w-44 h-28 sm:h-auto shrink-0 relative bg-[#FAF8F5] border-b-[1.5px] sm:border-b-0 sm:border-r-[1.5px] border-[#1E1414]">
          <img
            src={userDashboardUpload}
            alt="Kendriya Vidyalaya New Cantt campus grounds and assembly stage"
            className="w-full h-full object-cover"
          />
        </div>
        <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-[#B45309]">
              Help Absent Classmates
            </p>
            <h2 className="mt-0.5 font-display text-base font-bold text-[#1E1414]">
              Snap &amp; Share Today&apos;s Notebook Pages
            </h2>
            <p className="mt-1 text-xs font-medium text-[#6B5E58] leading-relaxed">
              Multi-page camera &amp; gallery upload with continuous page numbering.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="bento-btn min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-xs text-white bg-[#128807]"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{cfg.labels.campus_banner_button}</span>
            </button>
          </div>
        </div>
      </section>
      ) : null}

      {/* Feed: My Recent Uploads (Students see strictly their OWN uploads) & Published PDFs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section aria-labelledby="latest-submissions-heading" className="lg:col-span-7 space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <h2 id="latest-submissions-heading" className="font-display text-base font-bold text-[#1E1414]">
              {isOwner ? 'Latest Submissions' : 'My Recent Uploads'}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('submissions')}
              className="bento-pill px-2.5 py-0.5 bg-[#FFFDF9] inline-flex items-center gap-1 text-[11px] font-bold text-[#1E1414]"
            >
              <span>View all</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          {(() => {
            const visibleRecent = (summary?.latestSubmissions ?? []).filter(
              (s) => isOwner || s.contributor_id === user.id
            );
            if (!loading && summary && visibleRecent.length === 0) {
              return (
                <EmptyState
                  icon={<Upload className="w-5 h-5" />}
                  illustrationSrc={emptyArchiveBooks}
                  illustrationAlt="Six neat Class 5E subject notebooks ready for daily pages"
                  title={isOwner ? 'No notebook submissions yet' : 'No uploads from you yet'}
                  description={
                    isOwner
                      ? 'Once Class 5E classmates photograph and upload daily schoolwork, recent submissions will appear here.'
                      : 'Pages you upload from your notebook will appear here for your own reference.'
                  }
                  action={
                    <button
                      type="button"
                      onClick={() => onNavigate('upload')}
                      className="bento-btn min-h-[40px] px-4 py-2 text-xs text-white bg-[var(--sangrah-primary,#603132)]"
                    >
                      Upload My Work
                    </button>
                  }
                />
              );
            }
            return (
              <div className="bento-card bg-[#FFFDF9] divide-y divide-[#1E1414]/12 overflow-hidden">
                {visibleRecent.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => onOpenTaskInNotebook(sub.task_id)}
                    className="w-full p-3.5 flex items-center justify-between gap-3 text-left active:bg-[#FAF8F5] transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {sub.pages[0]?.signed_url ? (
                        <img
                          src={resolveApiUrl(sub.pages[0].signed_url)}
                          alt={`${sub.task_title ?? 'Notebook'} page 1`}
                          referrerPolicy="no-referrer"
                          className="h-12 w-10 rounded-xl object-cover border-[1.5px] border-[#1E1414] shrink-0 bg-[#FAF8F5]"
                        />
                      ) : (
                        <div className="h-12 w-10 rounded-xl border-[1.5px] border-[#1E1414] bg-[#FBF6EA] flex items-center justify-center shrink-0">
                          <FileText className="w-4 h-4 text-[#603132]" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#1E1414] truncate">
                          {sub.task_title || 'Untitled chapter'}
                        </p>
                        <p className="mt-0.5 text-xs text-[#6B5E58] truncate">
                          <span className="font-bold text-[#603132]">{sub.subject_short_name}</span>
                          {' · '}
                          {isOwner ? sub.contributor_name : 'Uploaded by you'} · {sub.pages.length}p
                        </p>
                        <p className="mt-0.5 text-[10px] text-[#8C7B73] tabular-nums">
                          {formatAcademicDate(sub.academic_date)} · {formatIstTimestamp(sub.submitted_at)}
                        </p>
                      </div>
                    </div>
                    <FolderOpen className="w-4 h-4 text-[#603132] shrink-0" />
                  </button>
                ))}
              </div>
            );
          })()}
        </section>

        <div className="lg:col-span-5 space-y-5">
          <section aria-labelledby="recent-pdfs-heading" className="space-y-2.5">
            <div className="flex items-center justify-between px-0.5">
              <h2 id="recent-pdfs-heading" className="font-display text-base font-bold text-[#1E1414]">
                Ready Notebook PDFs
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('notebook')}
                className="bento-pill px-2.5 py-0.5 bg-[#FFFDF9] text-[11px] font-bold text-[#1E1414]"
              >
                All PDFs
              </button>
            </div>

            {!loading && summary && summary.recentPdfs.length === 0 ? (
              <div className="bento-card p-4 text-xs font-medium text-[#6B5E58]">
                No compiled PDFs published yet. Open Digital Notebook to generate or download A4 study PDFs.
              </div>
            ) : (
              <div className="bento-card bg-[#FFFDF9] divide-y divide-[#1E1414]/12 overflow-hidden">
                {(summary?.recentPdfs ?? []).map((pdf) => {
                  const pdfHref = pdf.signed_url ? resolveApiUrl(pdf.signed_url) : '';
                  return (
                    <div key={pdf.id} className="p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#1E1414] truncate">{pdf.title}</p>
                        <p className="mt-0.5 text-[11px] text-[#6B5E58] tabular-nums">
                          v{pdf.version_number} · {pdf.page_count} pages · {formatBytes(pdf.file_size_bytes)}
                        </p>
                      </div>
                      {pdfHref ? (
                        <a
                          href={`${pdfHref}${pdfHref.includes('?') ? '&' : '?'}download=1`}
                          download
                          className="bento-btn min-h-[34px] inline-flex items-center gap-1 px-3 py-1 text-xs text-[#1E1414] bg-[#D9F2D0] shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>PDF</span>
                        </a>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section aria-labelledby="previous-dates-heading" className="space-y-2.5">
            <h2 id="previous-dates-heading" className="font-display text-base font-bold text-[#1E1414] px-0.5">
              Past School Days
            </h2>
            {!loading && summary && summary.recentDates.length === 0 ? (
              <div className="bento-card p-4 text-xs font-medium text-[#6B5E58]">
                Dates with recorded Class 5E work will appear here.
              </div>
            ) : (
              <div className="bento-card bg-[#FFFDF9] divide-y divide-[#1E1414]/12 overflow-hidden">
                {(summary?.recentDates ?? []).map((d) => (
                  <button
                    key={d.academic_date}
                    type="button"
                    onClick={() => {
                      onChangeDate(d.academic_date);
                      onNavigate('daily');
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between text-left active:bg-[#FAF8F5]"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-bold text-[#1E1414]">
                      <CalendarDays className="w-4 h-4 text-[#B45309]" />
                      <span>{formatAcademicDate(d.academic_date, { includeWeekday: true })}</span>
                    </span>
                    <span className="text-[11px] font-medium text-[#6B5E58] tabular-nums">
                      {d.task_count} {d.task_count === 1 ? 'lesson' : 'lessons'} · {d.submission_count} {d.submission_count === 1 ? 'upload' : 'uploads'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
