import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  Download,
  FileText,
  Upload,
} from 'lucide-react';
import type { DashboardSummary, StudentProfile } from '../types/classwork';
import emptyArchiveBooks from '../assets/images/empty_archive_books_1796037651926.jpg';
import userSchoolHero from '../assets/images/user_school_hero.png';
import userDashboardUpload from '../assets/images/user_dashboard_upload.webp';
import { api } from '../services/api';
import { formatAcademicDate, formatIstTimestamp } from '../utils/academicDate';
import { formatBytes } from '../utils/notebookRules';
import { DateNavigator, EmptyState } from './ui/CommonUI';
import { SchoolEmblem } from './ui/SchoolEmblem';

export function DashboardView({
  user,
  selectedDate,
  onChangeDate,
  onNavigate,
  onOpenSubjectDaily,
  onOpenSubjectNotebook,
  onOpenTaskInNotebook,
}: {
  user: StudentProfile;
  selectedDate: string;
  onChangeDate: (date: string) => void;
  onNavigate: (tab: 'daily' | 'upload' | 'notebook' | 'submissions' | 'admin') => void;
  onOpenSubjectDaily: (subjectId: string) => void;
  onOpenSubjectNotebook: (subjectId: string) => void;
  onOpenTaskInNotebook: (taskId: string) => void;
}) {
  const isOwner = user.role === 'owner';
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getDashboard(selectedDate)
      .then((data) => {
        if (active) setSummary(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load dashboard');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedDate]);

  return (
    <div className="space-y-8">
      {/* Compact KVS Editorial Identity Banner */}
      <section className="rounded-2xl border border-[#E8E0D5] bg-white overflow-hidden">
        <div className="kvs-tricolour-rule" />
        <div className="grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-8 p-5 sm:p-6 flex flex-col justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <SchoolEmblem size="md" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#6B5E58]">
                  Kendriya Vidyalaya New Cantt, Prayagraj · 1st Shift · Class 5E
                </p>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <h1 className="font-devanagari text-2xl sm:text-3xl font-bold text-[#603132]">
                    संग्रह
                  </h1>
                  <span className="font-devanagari text-sm sm:text-base font-semibold text-[#B45309]">
                    क्लास का काम, संग्रह के नाम!
                  </span>
                </div>
                <p className="mt-1 text-xs text-[#6B5E58]">
                  Showing work for{' '}
                  <strong className="text-[#2C1B1B]">
                    {formatAcademicDate(selectedDate, { includeWeekday: true })}
                  </strong>{' '}
                  · Independent student-made Class 5E archive (not an official school portal)
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <DateNavigator date={selectedDate} onChange={onChangeDate} label="Dashboard academic date" />
              <button
                type="button"
                onClick={() => onNavigate('upload')}
                className="min-h-[40px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4A2526] transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4" />
                <span>Quick Upload</span>
              </button>
            </div>
          </div>

          <div className="hidden lg:block lg:col-span-4 relative border-l border-[#E8E0D5]">
            <img
              src={userSchoolHero}
              alt="Kendriya Vidyalaya New Cantt Prayagraj school entrance facade"
              className="h-full w-full object-cover min-h-[168px]"
            />
          </div>
        </div>
      </section>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}

      {/* 4-column actual database KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {loading || !summary ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-[#E8E0D5] bg-white p-5 animate-pulse">
              <div className="h-3 w-24 bg-[#EFE8DD] rounded" />
              <div className="mt-3 h-7 w-12 bg-[#EFE8DD] rounded" />
            </div>
          ))
        ) : (
          <>
            <button
              type="button"
              onClick={() => onNavigate('daily')}
              className="text-left rounded-xl border border-[#E8E0D5] bg-white p-5 hover:border-[#D7B56D] transition-colors"
            >
              <p className="text-xs font-medium text-[#6B5E58]">Tasks on Selected Date</p>
              <p className="mt-2 font-display text-2xl font-bold text-[#603132] tabular-nums">
                {summary.todayTaskCount}
              </p>
              <p className="mt-1 text-xs text-[#6B5E58]">{formatAcademicDate(selectedDate)}</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('notebook')}
              className="text-left rounded-xl border border-[#E8E0D5] bg-white p-5 hover:border-[#D7B56D] transition-colors"
            >
              <p className="text-xs font-medium text-[#6B5E58]">Pending Review Tasks</p>
              <p className="mt-2 font-display text-2xl font-bold text-[#603132] tabular-nums">
                {summary.pendingReviewCount}
              </p>
              <p className="mt-1 text-xs text-[#6B5E58]">Not yet finalised</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('notebook')}
              className="text-left rounded-xl border border-[#E8E0D5] bg-white p-5 hover:border-[#D7B56D] transition-colors"
            >
              <p className="text-xs font-medium text-[#6B5E58]">Missing Notebook Pages</p>
              <p className="mt-2 font-display text-2xl font-bold text-[#603132] tabular-nums">
                {summary.missingNotebookPagesCount}
              </p>
              <p className="mt-1 text-xs text-[#6B5E58]">Unfilled or needs replacement</p>
            </button>

            <button
              type="button"
              onClick={() =>
                user.role === 'owner' && (summary.pendingStudentsCount > 0 || summary.openReportsCount > 0)
                  ? onNavigate('admin')
                  : onNavigate('notebook')
              }
              className="text-left rounded-xl border border-[#E8E0D5] bg-white p-5 hover:border-[#D7B56D] transition-colors"
            >
              <p className="text-xs font-medium text-[#6B5E58]">
                {user.role === 'owner' ? 'Owner Action Queue' : 'Published Study PDFs'}
              </p>
              <p className="mt-2 font-display text-2xl font-bold text-[#128807] tabular-nums">
                {user.role === 'owner'
                  ? summary.pendingStudentsCount + summary.openReportsCount
                  : summary.recentPdfs.length}
              </p>
              <p className="mt-1 text-xs text-[#6B5E58]">
                {user.role === 'owner'
                  ? `${summary.pendingStudentsCount} approvals · ${summary.openReportsCount} reports`
                  : 'Compiled A4 archives'}
              </p>
            </button>
          </>
        )}
      </div>

      {/* Daily Work Upload Spotlight Banner */}
      <section className="rounded-2xl border border-[#E8E0D5] bg-white overflow-hidden grid grid-cols-1 lg:grid-cols-12">
        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center space-y-4">
          <p className="text-xs font-bold tracking-wider uppercase text-[#B45309]">
            KV New Cantt · Class 5E Archive
          </p>
          <h2 className="text-xl sm:text-2xl font-bold text-[#603132] leading-tight">
            Share Today's Classwork &amp; Homework Pages
          </h2>
          <p className="text-sm text-[#6B5E58] leading-relaxed">
            Attended school today? Photograph your notebook pages clearly so absent classmates can catch up on all exercises, blackboard diagrams, and homework assignments.
          </p>
          <div>
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#128807] hover:bg-[#0E6E05] rounded-lg transition-colors whitespace-nowrap shadow-xs"
            >
              <Upload className="w-4 h-4" />
              <span>Upload Notebook Pages Now</span>
            </button>
          </div>
        </div>
        <div className="lg:col-span-5 border-t lg:border-t-0 lg:border-l border-[#E8E0D5] bg-[#FAF8F5] relative overflow-hidden flex items-center justify-center">
          <img
            src={userDashboardUpload}
            alt="Kendriya Vidyalaya New Cantt campus grounds and assembly stage"
            className="w-full h-full aspect-[16/9] object-cover"
          />
        </div>
      </section>

      {/* Six Class 5E Subject Cards */}
      <section aria-labelledby="subjects-heading">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div>
            <h2 id="subjects-heading" className="text-lg font-bold text-[#603132]">
              Class 5E Subjects
            </h2>
            <p className="text-xs text-[#6B5E58]">
              Pick any of the six subjects to browse daily uploads or inspect its curated Digital Notebook.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {(summary?.subjects ?? []).map((subj) => (
            <div
              key={subj.id}
              className="rounded-xl border border-[#E8E0D5] bg-white p-5 flex flex-col justify-between gap-4 hover:border-[#D7B56D] transition-colors"
            >
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-[#B45309]">{subj.code}</span>
                  <span className="text-xs text-[#6B5E58] tabular-nums">
                    {subj.dateTaskCount} on {formatAcademicDate(selectedDate)}
                  </span>
                </div>
                <h3 className="mt-2 text-base font-bold text-[#2C1B1B] leading-snug">
                  {subj.name}
                </h3>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6B5E58] tabular-nums">
                  <span>{subj.totalTaskCount} total tasks</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#128807] font-medium">{subj.finalisedTaskCount} finalised</span>
                  {subj.missingPagesCount > 0 ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#C2410C] font-medium">
                        {subj.missingPagesCount} missing pages
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-3 border-t border-[#F2ECE3]">
                <button
                  type="button"
                  onClick={() => onOpenSubjectDaily(subj.id)}
                  className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-medium text-[#4A3E3A] bg-[#FAF8F5] border border-[#E8E0D5] hover:bg-[#F3ECE2] rounded-lg transition-colors whitespace-nowrap"
                >
                  Daily Work
                </button>
                <button
                  type="button"
                  onClick={() => onOpenSubjectNotebook(subj.id)}
                  className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#603132] bg-[#F5EFE6] border border-[#D7B56D]/60 hover:bg-[#EDE3D4] rounded-lg transition-colors whitespace-nowrap"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Notebook</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Two-column lower section: Latest Submissions + Recent PDFs & Previous Dates */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section aria-labelledby="latest-submissions-heading" className="lg:col-span-7 space-y-3">
          <div className="flex items-center justify-between">
            <h2 id="latest-submissions-heading" className="text-lg font-bold text-[#603132]">
              {isOwner ? 'Latest Submissions' : 'My Recent Uploads'}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('submissions')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#603132] hover:underline whitespace-nowrap"
            >
              <span>{isOwner ? 'All submissions' : 'My uploads'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {!loading && summary && summary.latestSubmissions.length === 0 ? (
            <EmptyState
              icon={<Upload className="w-5 h-5" />}
              illustrationSrc={emptyArchiveBooks}
              illustrationAlt="Six neat Class 5E subject notebooks ready for daily pages"
              title={isOwner ? 'No notebook submissions yet' : 'No uploads yet'}
              description={
                isOwner
                  ? 'Once Class 5E classmates photograph and upload daily schoolwork, recent submissions will appear here for review.'
                  : 'Pages you upload from your notebook will appear here for your own reference.'
              }
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('upload')}
                  className="min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-[#603132] rounded-lg hover:bg-[#4A2526]"
                >
                  Upload First Notebook Work
                </button>
              }
            />
          ) : (
            <div className="rounded-xl border border-[#E8E0D5] bg-white divide-y divide-[#F2ECE3]">
              {(summary?.latestSubmissions ?? []).map((sub) => (
                <div
                  key={sub.id}
                  className="p-4 flex items-center justify-between gap-4 hover:bg-[#FAF8F5]/70 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {sub.pages[0]?.signed_url ? (
                      <img
                        src={sub.pages[0].signed_url}
                        alt={`${sub.task_title ?? 'Notebook'} page 1`}
                        referrerPolicy="no-referrer"
                        className="h-12 w-10 rounded object-cover border border-[#E8E0D5] shrink-0 bg-[#FAF8F5]"
                      />
                    ) : (
                      <div className="h-12 w-10 rounded border border-[#E8E0D5] bg-[#FAF8F5] flex items-center justify-center shrink-0">
                        <FileText className="w-4 h-4 text-[#8C7B73]" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenTaskInNotebook(sub.task_id)}
                        className="text-left text-sm font-semibold text-[#2C1B1B] hover:text-[#603132] truncate block max-w-full"
                      >
                        {sub.task_title || 'Untitled task'}
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#6B5E58]">
                        <span className="font-medium text-[#603132]">{sub.subject_short_name}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {sub.contributor_name} (Roll {sub.contributor_roll})
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {sub.pages.length} {sub.pages.length === 1 ? 'page' : 'pages'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#8C7B73] tabular-nums">
                        Work date {formatAcademicDate(sub.academic_date)} · Uploaded{' '}
                        {formatIstTimestamp(sub.submitted_at)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenTaskInNotebook(sub.task_id)}
                    className="min-h-[38px] px-3 text-xs font-semibold text-[#603132] border border-[#E8E0D5] rounded-lg hover:bg-[#FAF8F5] whitespace-nowrap shrink-0"
                  >
                    Inspect
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <div className="lg:col-span-5 space-y-6">
          {/* Recently Published PDFs */}
          <section aria-labelledby="recent-pdfs-heading" className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 id="recent-pdfs-heading" className="text-lg font-bold text-[#603132]">
                Recently Published PDFs
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('notebook')}
                className="text-xs font-semibold text-[#603132] hover:underline whitespace-nowrap"
              >
                Compile PDF
              </button>
            </div>

            {!loading && summary && summary.recentPdfs.length === 0 ? (
              <div className="rounded-xl border border-[#E8E0D5] bg-white p-5 text-sm text-[#6B5E58]">
                No compiled PDFs published yet. After selecting clear pages in the Digital Notebook, the owner can publish Daily, Subject, or Complete Class 5E PDFs.
              </div>
            ) : (
              <div className="rounded-xl border border-[#E8E0D5] bg-white divide-y divide-[#F2ECE3]">
                {(summary?.recentPdfs ?? []).map((pdf) => (
                  <div key={pdf.id} className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#2C1B1B] truncate">{pdf.title}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[#6B5E58] tabular-nums">
                        <span>v{pdf.version_number}</span>
                        <span aria-hidden="true">·</span>
                        <span>{pdf.page_count} pages</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(pdf.file_size_bytes)}</span>
                      </div>
                    </div>
                    {pdf.signed_url ? (
                      <a
                        href={`${pdf.signed_url}${pdf.signed_url.includes('?') ? '&' : '?'}download=1`}
                        download
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#128807] bg-[#F0FDF4] border border-[#128807]/25 hover:bg-[#DCFCE7] rounded-lg whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </a>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Quick Access to Previous Dates */}
          <section aria-labelledby="previous-dates-heading" className="space-y-3">
            <h2 id="previous-dates-heading" className="text-lg font-bold text-[#603132]">
              Recent Academic Dates
            </h2>
            {!loading && summary && summary.recentDates.length === 0 ? (
              <div className="rounded-xl border border-[#E8E0D5] bg-white p-5 text-sm text-[#6B5E58]">
                Dates with recorded Class 5E work will appear here for quick catch-up browsing.
              </div>
            ) : (
              <div className="rounded-xl border border-[#E8E0D5] bg-white divide-y divide-[#F2ECE3]">
                {(summary?.recentDates ?? []).map((d) => (
                  <button
                    key={d.academic_date}
                    type="button"
                    onClick={() => {
                      onChangeDate(d.academic_date);
                      onNavigate('daily');
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#FAF8F5] transition-colors"
                  >
                    <span className="inline-flex items-center gap-2 text-sm font-medium text-[#2C1B1B]">
                      <CalendarDays className="w-4 h-4 text-[#B45309]" />
                      <span>{formatAcademicDate(d.academic_date, { includeWeekday: true })}</span>
                    </span>
                    <span className="text-xs text-[#6B5E58] tabular-nums">
                      {d.task_count} {d.task_count === 1 ? 'task' : 'tasks'} · {d.submission_count}{' '}
                      {d.submission_count === 1 ? 'upload' : 'uploads'}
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
