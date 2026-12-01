import React, { useState } from 'react';
import { CheckCircle2, Database, Flame, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import type { AuthSessionResponse } from '../types/classwork';
import { api } from '../services/api';
import { isFirebaseClientConfigured } from '../services/firebase';
import { formatIstTimestamp } from '../utils/academicDate';
import { SchoolEmblem } from './ui/SchoolEmblem';

export function SettingsView({
  session,
  onLogout,
}: {
  session: AuthSessionResponse;
  onLogout: () => Promise<void>;
}) {
  const user = session.user!;
  const infra = session.infrastructure;
  const firebaseClientOk = isFirebaseClientConfigured();
  const firebaseFullOk = firebaseClientOk && infra.firebaseConfigured;

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);

  const minPwLen = user.role === 'owner' ? 8 : 6;

  async function handlePasswordChange(e: React.FormEvent) {
    e.preventDefault();
    setPwError(null);
    setPwSuccess(null);

    if (newPassword.length < minPwLen) {
      setPwError(`New password must be at least ${minPwLen} characters long.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('New password and confirmation do not match.');
      return;
    }

    setPwBusy(true);
    try {
      await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwSuccess('Your password has been updated securely.');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setPwBusy(false);
    }
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-center gap-3.5">
        <SchoolEmblem size="md" />
        <div>
          <p className="text-xs font-semibold text-[#B45309]">
            संग्रह · Account &amp; Archive Configuration
          </p>
          <h1 className="mt-0.5 font-display text-2xl sm:text-3xl font-bold text-[#603132]">
            Settings
          </h1>
        </div>
      </div>

      {/* Signed-in Identity */}
      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-[#603132]">Signed-In Identity</h2>
            <p className="text-xs text-[#6B5E58]">
              Only your display name and roll number are stored. Roles are verified exclusively on the server.
            </p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-red-700 border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap self-start sm:self-auto"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 pt-4 border-t border-[#F2ECE3] text-sm">
          <div className="lg:col-span-3">
            <dt className="text-xs text-[#6B5E58]">Display Name</dt>
            <dd className="mt-1 font-semibold text-[#2C1B1B]">{user.display_name}</dd>
          </div>
          <div className="lg:col-span-4">
            <dt className="text-xs text-[#6B5E58]">
              {user.role === 'owner' ? 'Admin Email' : 'Roll Number'}
            </dt>
            <dd className="mt-1 font-mono text-xs sm:text-sm font-semibold text-[#603132] break-words">
              {user.role === 'owner' ? user.email || 'OWNER' : user.roll_number}
            </dd>
          </div>
          <div className="lg:col-span-3">
            <dt className="text-xs text-[#6B5E58]">Workspace Role</dt>
            <dd className="mt-1 font-semibold text-[#128807]">
              {user.role === 'owner' ? 'Sole Archive Owner' : 'Approved Class 5E Student'}
            </dd>
          </div>
          <div className="lg:col-span-2">
            <dt className="text-xs text-[#6B5E58]">Joined On</dt>
            <dd className="mt-1 text-xs text-[#4A3E3A] tabular-nums">
              {formatIstTimestamp(user.created_at)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Change Password */}
      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-4">
        <div className="flex items-start gap-3">
          <KeyRound className="w-5 h-5 text-[#603132] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-bold text-[#603132]">
              {user.role === 'owner' ? 'Update Owner Admin Password' : 'Change Account Password'}
            </h2>
            <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
              {user.role === 'owner'
                ? 'Keep your Admin Panel password private. Only your owner account can approve students, curate notebook pages, and publish PDFs.'
                : 'Update the password you use to sign in with your Class 5E roll number.'}
            </p>
          </div>
        </div>

        {pwError ? (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {pwError}
          </div>
        ) : null}

        {pwSuccess ? (
          <div role="status" className="rounded-lg border border-[#128807]/25 bg-[#F2FBF1] px-3.5 py-2.5 text-xs text-[#128807] inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{pwSuccess}</span>
          </div>
        ) : null}

        <form onSubmit={handlePasswordChange} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="settings-current-pw" className="block text-xs font-medium text-[#4A3E3A]">
              Current Password
            </label>
            <input
              id="settings-current-pw"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Enter current password"
              className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="settings-new-pw" className="block text-xs font-medium text-[#4A3E3A]">
              New Password (min {minPwLen} chars)
            </label>
            <input
              id="settings-new-pw"
              type="password"
              required
              minLength={minPwLen}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Choose new password"
              className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="settings-confirm-pw" className="block text-xs font-medium text-[#4A3E3A]">
              Confirm New Password
            </label>
            <input
              id="settings-confirm-pw"
              type="password"
              required
              minLength={minPwLen}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter new password"
              className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-3 pt-1">
            <button
              type="submit"
              disabled={pwBusy}
              className="min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-[#603132] rounded-lg hover:bg-[#4A2526] disabled:opacity-50"
            >
              {pwBusy ? 'Updating password...' : 'Save New Password'}
            </button>
          </div>
        </form>
      </section>

      {/* Class 5E Info */}
      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-3">
        <h2 className="text-base font-bold text-[#603132] inline-flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#128807]" />
          <span>Class 5E Private Archive Details</span>
        </h2>
        <p className="text-xs text-[#6B5E58]">
          Independently operated student project for Kendriya Vidyalaya New Cantt, Prayagraj (1st Shift) — Class 5E. Not an official KVS or school portal.
        </p>
        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 text-sm">
          <div>
            <dt className="text-xs text-[#6B5E58]">Class Scope</dt>
            <dd className="mt-1 font-semibold text-[#2C1B1B]">{session.classInfo.name || 'Class 5E'}</dd>
          </div>
          <div>
            <dt className="text-xs text-[#6B5E58]">Academic Year</dt>
            <dd className="mt-1 font-semibold text-[#2C1B1B] tabular-nums">
              {session.classInfo.academic_year || '2026-27'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#6B5E58]">Academic Timezone</dt>
            <dd className="mt-1 font-mono text-xs font-semibold text-[#603132]">
              {session.classInfo.timezone || 'Asia/Kolkata'}
            </dd>
          </div>
        </dl>
        {user.role === 'owner' && session.classInfo.invite_code ? (
          <div className="pt-3 border-t border-[#F2ECE3]">
            <p className="text-xs text-[#6B5E58]">Universal Class 5E Invite ID (Owner &amp; Members)</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#603132]">
              {session.classInfo.invite_code}
            </p>
          </div>
        ) : null}
      </section>

      {/* Firebase Authentication Diagnostics */}
      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-4">
        <div className="flex items-start gap-3">
          <Flame className="w-5 h-5 text-[#FF9939] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-bold text-[#603132]">
              Firebase Authentication Integration
            </h2>
            <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
              {firebaseFullOk
                ? `Connected to Firebase project ${infra.firebaseProjectId}. Google Sign-In and Firebase Email authentication are cryptographically verified on the server using Google's public X.509 certificates.`
                : 'Firebase client and server verification hooks are installed and ready. Add your VITE_FIREBASE_* keys (and FIREBASE_PROJECT_ID) in AI Studio Secrets or Vercel Environment Variables to activate Google & Firebase Email login alongside Class 5E Roll-Number sign-in.'}
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] p-4 space-y-1.5 text-xs">
          <p className="font-semibold text-[#603132]">
            Firebase Status:{' '}
            <span className={firebaseFullOk ? 'text-[#128807]' : 'text-[#B45309]'}>
              {firebaseFullOk
                ? `Active (${infra.firebaseProjectId})`
                : 'Awaiting VITE_FIREBASE_* Environment Variables'}
            </span>
          </p>
          <p className="text-[#6B5E58]">
            Required public web config keys:{' '}
            <span className="font-mono text-[#2C1B1B]">
              VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID, FIREBASE_PROJECT_ID
            </span>
          </p>
        </div>
      </section>

      {/* Supabase Backend & Deployment Diagnostics */}
      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-4">
        <div className="flex items-start gap-3">
          <Database className="w-5 h-5 text-[#603132] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-bold text-[#603132]">
              Supabase Database &amp; Private Storage Configuration
            </h2>
            <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
              {infra.supabaseConfigured
                ? 'Connected to your live Supabase PostgreSQL database, Row Level Security policies, and Private Storage buckets.'
                : infra.supabaseSchemaPending
                  ? 'Supabase credentials are configured, and the app is running seamlessly on local private storage while waiting for the Supabase database schema migration to be executed.'
                  : 'Supabase credentials are not configured in this environment yet. संग्रह (Sangrah) is running on its local 11-table SQLite relational database and private signed-URL storage so every workflow operates end-to-end.'}
            </p>
          </div>
        </div>

        {infra.supabaseSchemaPending ? (
          <div className="rounded-lg border border-[#FF9939]/50 bg-[#FFF8F0] p-4 text-xs text-[#7C2D12] space-y-1.5">
            <p className="font-bold">Action to Enable Live Supabase Cloud Tables</p>
            <p className="leading-relaxed">
              Open your Supabase SQL Editor and run{' '}
              <span className="font-mono font-semibold">supabase/migrations/0001_initial_schema.sql</span>{' '}
              to add all required Sangrah tables and columns, then restart the app. Until then, all logins, uploads, Digital Notebook curation, and PDFs work smoothly via local private storage.
            </p>
          </div>
        ) : null}

        <div className="rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] p-4 space-y-2 text-xs">
          <p className="font-semibold text-[#603132]">
            Active Persistence Mode:{' '}
            <span className="font-mono text-[#2C1B1B]">
              {infra.mode === 'supabase'
                ? 'Supabase Postgres + Private Storage'
                : 'Local SQLite + Private Signed-URL Storage'}
            </span>
          </p>

          {infra.missingEnvVars.length > 0 ? (
            <div>
              <p className="text-[#B45309] font-semibold">Missing Supabase Environment Variables:</p>
              <p className="mt-1 font-mono text-[#4A3E3A]">{infra.missingEnvVars.join(', ')}</p>
            </div>
          ) : null}

          <p className="text-[#6B5E58] leading-relaxed pt-1">
            To deploy on Vercel with Supabase &amp; Firebase: run{' '}
            <span className="font-mono text-[#603132]">
              supabase/migrations/0001_initial_schema.sql
            </span>{' '}
            in your Supabase SQL Editor, then configure your environment variables in Secrets / Vercel Project Settings. See{' '}
            <span className="font-mono text-[#603132]">SETUP.md</span> for step-by-step instructions.
          </p>
        </div>
      </section>
    </div>
  );
}
