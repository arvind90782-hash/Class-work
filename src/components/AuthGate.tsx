import React, { useEffect, useState } from 'react';
import { Clock, Eye, EyeOff, Lock, LogOut, RefreshCw, ShieldCheck, UserPlus } from 'lucide-react';
import type { AuthSessionResponse, StudentProfile } from '../types/classwork';
import userSchoolHero from '../assets/images/user_school_hero.png';
import { api } from '../services/api';
import {
  formatAuthError,
  isFirebaseClientConfigured,
  registerWithFirebaseEmail,
  signInWithFirebaseEmail,
  signInWithFirebaseGoogle,
  signOutFirebase,
} from '../services/firebase';
import { SchoolEmblem } from './ui/SchoolEmblem';

type AuthMode = 'signin' | 'join' | 'owner_setup';

export function AuthGate({
  session,
  sessionError,
  onAuthenticated,
  onRefreshSession,
}: {
  session: AuthSessionResponse;
  sessionError?: string | null;
  onAuthenticated: (user: StudentProfile, token: string) => Promise<void>;
  onRefreshSession: () => Promise<void>;
}) {
  const needsOwnerSetup = !session.infrastructure.ownerBootstrapped;
  const firebaseReady = isFirebaseClientConfigured() && session.infrastructure.firebaseConfigured;
  const [mode, setMode] = useState<AuthMode>(needsOwnerSetup ? 'owner_setup' : 'signin');

  // Sign in state
  const [identifier, setIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Join Class 5E student state
  const [inviteCode, setInviteCode] = useState('KVS5E-NX26');
  const [displayName, setDisplayName] = useState('');
  const [rollNumber, setRollNumber] = useState('');
  const [studentContact, setStudentContact] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const [showStudentPassword, setShowStudentPassword] = useState(false);

  // Post-Firebase sign-in Class 5E join completion state
  const [pendingFirebaseJoin, setPendingFirebaseJoin] = useState<{
    idToken: string;
    email: string | null;
    name: string | null;
    contact: string;
  } | null>(null);

  // First-time owner setup state (non-secret defaults only; password is always chosen by owner or set via Secrets)
  const [ownerName, setOwnerName] = useState('Nishant singh');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [showOwnerPassword, setShowOwnerPassword] = useState(false);
  const [initialInviteCode, setInitialInviteCode] = useState('KVS5E-NX26');

  useEffect(() => {
    if (!needsOwnerSetup && mode === 'owner_setup') {
      setMode('signin');
    }
  }, [needsOwnerSetup, mode]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // If authenticated but pending or suspended, render private approval gate
  if (session.authenticated && session.user && session.user.status !== 'approved') {
    const isPending = session.user.status === 'pending';
    return (
      <div className="min-h-screen bg-[#FAF8F5] flex items-center justify-center p-4">
        <div className="w-full max-w-lg rounded-2xl border border-[#E8E0D5] bg-white overflow-hidden">
          <div className="kvs-tricolour-rule" />
          <div className="p-8">
            <div className="flex items-center gap-3.5">
              <SchoolEmblem size="md" />
              <div>
                <p className="text-xs font-medium text-[#6B5E58]">
                  संग्रह · Class 5E Private Archive · KV New Cantt, Prayagraj
                </p>
                <h1 className="text-xl font-bold text-[#603132]">
                  {isPending ? 'Awaiting Owner Approval' : 'Account Suspended'}
                </h1>
              </div>
            </div>

            <div className="mt-5 flex items-start gap-3 rounded-xl border border-[#E8E0D5] bg-[#FAF8F5] p-4">
              {isPending ? (
                <Clock className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
              ) : (
                <Lock className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
              )}
              <p className="text-sm text-[#4A3E3A] leading-relaxed">
                {isPending
                  ? `Hello ${session.user.display_name} (Roll ${session.user.roll_number}). Your request to join the Class 5E Sangrah archive has been recorded. For student privacy, notebook pages stay locked until the archive owner approves your account.`
                  : `Hello ${session.user.display_name} (Roll ${session.user.roll_number}). Access to the Class 5E archive is currently suspended. Please check with the archive owner if you believe this is a mistake.`}
              </p>
            </div>

            <div className="mt-6 pt-5 border-t border-[#F0E9DF] flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onRefreshSession();
                  } finally {
                    setBusy(false);
                  }
                }}
                className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#603132] rounded-lg hover:bg-[#4A2526] transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
                <span>Check Approval Status</span>
              </button>

              <button
                type="button"
                onClick={async () => {
                  await signOutFirebase();
                  await api.logout();
                  setMode('signin');
                  setStudentPassword('');
                  setLoginPassword('');
                  setError(null);
                  await onRefreshSession();
                }}
                className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#4A3E3A] bg-white border border-[#E8E0D5] rounded-lg hover:bg-[#FAF8F5] transition-colors whitespace-nowrap"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  async function handleFirebaseGoogleSignIn() {
    setError(null);
    setBusy(true);
    try {
      const fb = await signInWithFirebaseGoogle();
      const res = await api.firebaseLogin(fb.idToken);
      if (res.needsClassJoin) {
        setPendingFirebaseJoin({
          idToken: fb.idToken,
          email: res.firebaseUser.email || fb.email,
          name: res.firebaseUser.name || fb.displayName,
          contact: res.firebaseUser.email || fb.email,
        });
        setDisplayName(res.firebaseUser.name || fb.displayName || '');
      } else {
        await onAuthenticated(res.user, res.token);
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteFirebaseJoin(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingFirebaseJoin) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.firebaseJoin({
        idToken: pendingFirebaseJoin.idToken,
        inviteCode,
        displayName,
        rollNumber,
        contact: pendingFirebaseJoin.contact.trim(),
      });
      setPendingFirebaseJoin(null);
      await onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const trimmedId = identifier.trim();
      try {
        const res = await api.login({ identifier: trimmedId, password: loginPassword });
        await onAuthenticated(res.user, res.token);
        return;
      } catch (localErr) {
        if (trimmedId.includes('@') && firebaseReady) {
          try {
            const fb = await signInWithFirebaseEmail(trimmedId, loginPassword);
            const res = await api.firebaseLogin(fb.idToken);
            if (res.needsClassJoin) {
              setPendingFirebaseJoin({
                idToken: fb.idToken,
                email: res.firebaseUser.email || fb.email,
                name: res.firebaseUser.name || fb.displayName,
                contact: res.firebaseUser.email || fb.email,
              });
              setDisplayName(res.firebaseUser.name || fb.displayName || '');
              return;
            }
            await onAuthenticated(res.user, res.token);
            return;
          } catch {
            throw localErr;
          }
        }
        throw localErr;
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.registerStudent({
        inviteCode: inviteCode.trim(),
        displayName: displayName.trim(),
        rollNumber: rollNumber.trim(),
        contact: studentContact.trim(),
        password: studentPassword,
      });
      await onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleOwnerBootstrap(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.bootstrapOwner({
        displayName: ownerName,
        email: ownerEmail,
        password: ownerPassword,
        inviteCode: initialInviteCode,
      });
      await onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Owner setup failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF8F5] grid lg:grid-cols-12">
      {/* Left KVS Editorial Heritage Panel */}
      <div className="lg:col-span-5 bg-[#603132] text-white flex flex-col justify-between relative overflow-hidden">
        <div className="kvs-tricolour-rule" />
        <div className="p-7 sm:p-10 lg:p-11 flex-1 flex flex-col justify-between">
          <div>
            {/* Pure-white emblem badge following KVS Graphic Identity Manual */}
            <div className="flex items-center gap-3.5">
              <SchoolEmblem size="md" />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#D7B56D]">
                  KV New Cantt, Prayagraj · 1st Shift
                </p>
                <div className="flex items-baseline gap-2 mt-0.5">
                  <span className="font-devanagari text-2xl font-bold text-white leading-none">
                    संग्रह
                  </span>
                  <span className="text-sm font-medium text-[#F5EAE6]/85">(Sangrah)</span>
                </div>
              </div>
            </div>

            <div className="mt-7">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[#D7B56D]/50 bg-[#4A2526]/70 px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-[#F7E4B5] mb-3">
                <span className="h-1.5 w-1.5 rounded-full bg-[#D7B56D]" aria-hidden="true" />
                <span>Beta · Testing Preview</span>
              </div>
              <p className="font-devanagari text-lg sm:text-xl font-bold text-[#D7B56D]">
                क्लास का काम, संग्रह के नाम!
              </p>
              <h1 className="mt-2 font-display text-2xl sm:text-3xl font-bold leading-tight text-white">
                Class 5E Digital Notebook &amp; Daily Schoolwork Archive
              </h1>
              <p className="mt-3 text-sm text-[#F5EAE6]/85 leading-relaxed max-w-md">
                Built independently by students of Class 5E so attending classmates can share clear notebook pages and absent friends never miss a lesson.
              </p>
            </div>

            {/* Custom editorial campus illustration */}
            <div className="mt-6 rounded-xl overflow-hidden border border-[#D7B56D]/35 bg-[#4A2526]">
              <img
                src={userSchoolHero}
                alt="Kendriya Vidyalaya New Cantt Prayagraj school entrance facade"
                className="w-full aspect-[16/9] object-cover"
              />
            </div>

            <div className="mt-6 space-y-3 border-t border-white/12 pt-5 text-xs text-[#F5EAE6]/85">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-white">Six Class 5E Subjects</span>
                <span className="font-devanagari text-[#D7B56D]">तत् त्वं पूषन् अपावृणु</span>
              </div>
              <p className="text-[#F5EAE6]/75 leading-relaxed">
                English · EVS / TWAU · Hindi · Mathematics · Computer · Music — organised by chapter and notebook page with verified class pages and A4 study PDFs.
              </p>
            </div>
          </div>

          <div className="mt-8 pt-4 border-t border-white/12 text-[11px] text-[#F5EAE6]/70 space-y-1">
            <p className="font-medium text-[#D7B56D]">
              Student-made Class 5E initiative · Not an official KVS or school portal
            </p>
            <p>
              {session.classInfo.name || 'Class 5E'} · Academic Year {session.classInfo.academic_year || '2026-27'} · Indian Standard Time (IST)
            </p>
          </div>
        </div>
      </div>

      {/* Right Authentication Card */}
      <div className="lg:col-span-7 flex items-center justify-center p-5 sm:p-8 lg:p-12">
        <div className="w-full max-w-md">
          {sessionError ? (
            <div role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              <p className="font-semibold">The sign-in service needs attention</p>
              <p className="mt-1 break-words text-xs leading-relaxed">{sessionError}</p>
              <button
                type="button"
                onClick={onRefreshSession}
                className="mt-3 min-h-[36px] rounded-lg border border-amber-500 px-3 py-1.5 text-xs font-semibold hover:bg-amber-100"
              >
                Retry connection
              </button>
            </div>
          ) : null}
          <div className="rounded-2xl border border-[#E8E0D5] bg-white p-6 sm:p-8 shadow-xs">
            {/* Post-Firebase Class 5E Join Completion Step */}
            {pendingFirebaseJoin ? (
              <form onSubmit={handleCompleteFirebaseJoin} className="space-y-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#128807]">
                    Google Account Verified
                  </p>
                  <h2 className="mt-1 text-lg font-bold text-[#603132]">
                    Complete Class 5E Registration
                  </h2>
                  <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
                    Signed in as <strong className="text-[#2C1B1B]">{pendingFirebaseJoin.email || 'Google Account'}</strong>. Enter the Class 5E invite code, your roll number, and an email or phone number so the owner can approve your account.
                  </p>
                </div>

                {error ? (
                  <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                    {error}
                  </div>
                ) : null}

                <div>
                  <label htmlFor="fb-join-invite" className="block text-xs font-medium text-[#4A3E3A]">
                    Class 5E Invite Code
                  </label>
                  <input
                    id="fb-join-invite"
                    type="text"
                    required
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="Ask the Class 5E archive owner"
                    className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm font-mono text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label htmlFor="fb-join-name" className="block text-xs font-medium text-[#4A3E3A]">
                      Student Name
                    </label>
                    <input
                      id="fb-join-name"
                      type="text"
                      required
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="e.g. Aarav Verma"
                      className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="fb-join-roll" className="block text-xs font-medium text-[#4A3E3A]">
                      Roll No.
                    </label>
                    <input
                      id="fb-join-roll"
                      type="text"
                      required
                      value={rollNumber}
                      onChange={(e) => setRollNumber(e.target.value)}
                      placeholder="e.g. 14"
                      className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm font-mono text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="fb-join-contact" className="block text-xs font-medium text-[#4A3E3A]">
                    Email or Phone Number
                  </label>
                  <input
                    id="fb-join-contact"
                    type="text"
                    required
                    maxLength={254}
                    pattern="([^\s@]+@[^\s@]+\.[^\s@]+|\+?[1-9][0-9 ()\-]{6,20})"
                    title="Enter a valid email address or phone number with 8 to 15 digits"
                    autoComplete="email"
                    value={pendingFirebaseJoin.contact}
                    onChange={(e) => setPendingFirebaseJoin({ ...pendingFirebaseJoin, contact: e.target.value })}
                    placeholder="you@example.com or +91 98765 43210"
                    className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-[#6B5E58]">
                    Your Google email is filled in; you may use a phone number instead.
                  </p>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="flex-1 min-h-[44px] rounded-lg bg-[#603132] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4A2526] disabled:opacity-50"
                  >
                    {busy ? 'Joining Class 5E...' : 'Request Class 5E Access'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await signOutFirebase();
                      setPendingFirebaseJoin(null);
                      setError(null);
                    }}
                    className="min-h-[44px] px-3.5 text-xs font-medium text-[#6B5E58] border border-[#E8E0D5] rounded-lg hover:bg-[#FAF8F5]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <>
                {/* Mode Switcher */}
                <div className="flex items-center gap-1 p-1 bg-[#F5EFE6] rounded-lg">
                  {needsOwnerSetup ? (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setMode('owner_setup');
                      }}
                      className={`flex-1 min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                        mode === 'owner_setup'
                          ? 'bg-white text-[#603132] shadow-xs'
                          : 'text-[#6B5E58] hover:text-[#603132]'
                      }`}
                    >
                      Owner Setup
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode('signin');
                    }}
                    className={`flex-1 min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      mode === 'signin'
                        ? 'bg-white text-[#603132] shadow-xs'
                        : 'text-[#6B5E58] hover:text-[#603132]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode('join');
                    }}
                    className={`flex-1 min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      mode === 'join'
                        ? 'bg-white text-[#603132] shadow-xs'
                        : 'text-[#6B5E58] hover:text-[#603132]'
                    }`}
                  >
                    Join Class 5E
                  </button>
                </div>

                {error ? (
                  <div
                    role="alert"
                    className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 leading-relaxed"
                  >
                    {error}
                  </div>
                ) : null}

                {/* Owner First-Run Bootstrap Form */}
                {mode === 'owner_setup' && needsOwnerSetup ? (
                  <form onSubmit={handleOwnerBootstrap} className="mt-6 space-y-4">
                    <div>
                      <h2 className="text-lg font-bold text-[#603132]">
                        First-Time Owner Setup
                      </h2>
                      <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
                        Set up the sole student owner &amp; administrator account for Class 5E Sangrah. Once completed, this form locks permanently.
                      </p>
                    </div>

                    <div>
                      <label htmlFor="owner-name" className="block text-xs font-medium text-[#4A3E3A]">
                        Owner Display Name
                      </label>
                      <input
                        id="owner-name"
                        type="text"
                        required
                        value={ownerName}
                        onChange={(e) => setOwnerName(e.target.value)}
                        placeholder="e.g. Nishant Singh"
                        className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="owner-email" className="block text-xs font-medium text-[#4A3E3A]">
                        Owner Email
                      </label>
                      <input
                        id="owner-email"
                        type="email"
                        required
                        value={ownerEmail}
                        onChange={(e) => setOwnerEmail(e.target.value)}
                        placeholder="owner@example.com"
                        className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="owner-password" className="block text-xs font-medium text-[#4A3E3A]">
                        Owner Password (min 8 characters)
                      </label>
                      <div className="relative mt-1.5">
                        <input
                          id="owner-password"
                          type={showOwnerPassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          value={ownerPassword}
                          onChange={(e) => setOwnerPassword(e.target.value)}
                          placeholder="Choose a strong password"
                          className="w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 pr-11 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowOwnerPassword((prev) => !prev)}
                          aria-label={showOwnerPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C7B73] hover:text-[#603132] transition-colors"
                        >
                          {showOwnerPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="initial-invite" className="block text-xs font-medium text-[#4A3E3A]">
                        Private Class 5E Invite Code
                      </label>
                      <input
                        id="initial-invite"
                        type="text"
                        required
                        minLength={4}
                        value={initialInviteCode}
                        onChange={(e) => setInitialInviteCode(e.target.value)}
                        placeholder="KVS5E-NX26"
                        className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm font-mono text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                      />
                      <p className="mt-1 text-xs text-[#6B5E58]">
                        Universal Class 5E invite ID shared across owner and classmates (default: KVS5E-NX26).
                      </p>
                    </div>

                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#603132] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4A2526] transition-colors disabled:opacity-50"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      <span>{busy ? 'Setting up owner...' : 'Complete Owner Setup'}</span>
                    </button>
                  </form>
                ) : null}

                {/* Sign In Form */}
                {mode === 'signin' ? (
                  <div className="mt-6 space-y-5">
                    <div>
                      <h2 className="text-lg font-bold text-[#603132]">Sign In to संग्रह</h2>
                      <p className="mt-1 text-xs text-[#6B5E58]">
                        Sign in with your Class 5E roll number or admin email.
                      </p>
                    </div>

                    <form onSubmit={handleSignIn} className="space-y-4">
                      <div>
                        <label htmlFor="login-identifier" className="block text-xs font-medium text-[#4A3E3A]">
                          Roll Number or Admin Email
                        </label>
                        <input
                          id="login-identifier"
                          type="text"
                          required
                          value={identifier}
                          onChange={(e) => setIdentifier(e.target.value)}
                          placeholder="e.g. 14 or admin email"
                          className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor="login-password" className="block text-xs font-medium text-[#4A3E3A]">
                          Password
                        </label>
                        <div className="relative mt-1.5">
                          <input
                            id="login-password"
                            type={showLoginPassword ? 'text' : 'password'}
                            required
                            value={loginPassword}
                            onChange={(e) => setLoginPassword(e.target.value)}
                            placeholder="Enter your password"
                            className="w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 pr-11 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowLoginPassword((prev) => !prev)}
                            aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C7B73] hover:text-[#603132] transition-colors"
                          >
                            {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] rounded-lg bg-[#603132] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4A2526] transition-colors disabled:opacity-50"
                      >
                        {busy ? 'Signing in...' : 'Sign In to Class 5E'}
                      </button>
                    </form>

                    {firebaseReady ? (
                      <>
                        <div className="relative flex items-center pt-1">
                          <div className="flex-1 border-t border-[#E8E0D5]" />
                          <span className="px-3 text-[11px] font-medium text-[#8C7B73]">
                            or continue with Google
                          </span>
                          <div className="flex-1 border-t border-[#E8E0D5]" />
                        </div>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleFirebaseGoogleSignIn}
                          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2.5 rounded-lg border border-[#D7B56D] bg-[#FAF8F5] px-4 py-2.5 text-sm font-semibold text-[#603132] hover:bg-[#F5EFE6] transition-colors disabled:opacity-50"
                        >
                          <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                            <path
                              fill="#4285F4"
                              d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                            />
                            <path
                              fill="#34A853"
                              d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24Z"
                            />
                            <path
                              fill="#FBBC05"
                              d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29v-3.1H1.29a12 12 0 0 0 0 10.78l4-3.1Z"
                            />
                            <path
                              fill="#EA4335"
                              d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76Z"
                            />
                          </svg>
                          <span>Continue with Google</span>
                        </button>
                      </>
                    ) : null}

                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setMode('join');
                        }}
                        className="text-xs text-[#603132] font-semibold hover:underline"
                      >
                        New to Class 5E? Join using invite code
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Student Private Invite Join Form */}
                {mode === 'join' ? (
                  <div className="mt-6 space-y-4">
                    <div>
                      <h2 className="text-lg font-bold text-[#603132]">Join Class 5E Archive</h2>
                      <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
                        Enter the Class 5E invite code (default: KVS5E-NX26), your name, roll number, and a valid email address or phone number.
                      </p>
                    </div>

                    <form onSubmit={handleRegister} className="space-y-4">
                      <div>
                        <label htmlFor="join-invite" className="block text-xs font-medium text-[#4A3E3A]">
                          Class 5E Invite Code
                        </label>
                        <input
                          id="join-invite"
                          type="text"
                          required
                          value={inviteCode}
                          onChange={(e) => setInviteCode(e.target.value)}
                          placeholder="e.g. KVS5E-NX26"
                          className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm font-mono text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label htmlFor="join-name" className="block text-xs font-medium text-[#4A3E3A]">
                            Student Display Name
                          </label>
                          <input
                            id="join-name"
                            type="text"
                            required
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            placeholder="e.g. Aarav Verma"
                            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label htmlFor="join-roll" className="block text-xs font-medium text-[#4A3E3A]">
                            Roll Number
                          </label>
                          <input
                            id="join-roll"
                            type="text"
                            required
                            value={rollNumber}
                            onChange={(e) => setRollNumber(e.target.value)}
                            placeholder="e.g. 14"
                            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm font-mono text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="join-password" className="block text-xs font-medium text-[#4A3E3A]">
                          Create Password (min 6 characters)
                        </label>
                        <div className="relative mt-1.5">
                          <input
                            id="join-password"
                            type={showStudentPassword ? 'text' : 'password'}
                            required
                            minLength={6}
                            value={studentPassword}
                            onChange={(e) => setStudentPassword(e.target.value)}
                            placeholder="Min. 6 characters"
                            className="w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 pr-11 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowStudentPassword((prev) => !prev)}
                            aria-label={showStudentPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C7B73] hover:text-[#603132] transition-colors"
                          >
                            {showStudentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label htmlFor="join-contact" className="block text-xs font-medium text-[#4A3E3A]">
                          Email or Phone Number
                        </label>
                        <input
                          id="join-contact"
                          type="text"
                          required
                          maxLength={254}
                          pattern="([^\s@]+@[^\s@]+\.[^\s@]+|\+?[1-9][0-9 ()\-]{6,20})"
                          title="Enter a valid email address or phone number with 8 to 15 digits"
                          autoComplete="email"
                          value={studentContact}
                          onChange={(e) => setStudentContact(e.target.value)}
                          placeholder="you@example.com or +91 98765 43210"
                          aria-describedby="join-contact-help"
                          className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#E8E0D5] px-3 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
                        />
                        <p id="join-contact-help" className="mt-1 text-[11px] text-[#6B5E58]">
                          Enter a valid email address or an international phone number.
                        </p>
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#128807] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0E6E05] transition-colors disabled:opacity-50"
                      >
                        <UserPlus className="w-4 h-4" />
                        <span>{busy ? 'Submitting request...' : 'Request Access to Class 5E'}</span>
                      </button>
                    </form>

                    {firebaseReady ? (
                      <>
                        <div className="relative flex items-center pt-1">
                          <div className="flex-1 border-t border-[#E8E0D5]" />
                          <span className="px-3 text-[11px] font-medium text-[#8C7B73]">
                            or join using Google account
                          </span>
                          <div className="flex-1 border-t border-[#E8E0D5]" />
                        </div>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleFirebaseGoogleSignIn}
                          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2.5 rounded-lg border border-[#D7B56D] bg-[#FAF8F5] px-4 py-2.5 text-sm font-semibold text-[#603132] hover:bg-[#F5EFE6] transition-colors disabled:opacity-50"
                        >
                          <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                            <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z" />
                            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24Z" />
                            <path fill="#FBBC05" d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29v-3.1H1.29a12 12 0 0 0 0 10.78l4-3.1Z" />
                            <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76Z" />
                          </svg>
                          <span>Continue with Google</span>
                        </button>
                      </>
                    ) : null}

                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setMode('signin');
                        }}
                        className="text-xs text-[#603132] font-semibold hover:underline"
                      >
                        Already registered? Sign in to your account
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>

          <p className="mt-4 text-center text-xs text-[#6B5E58] leading-relaxed">
            Private Class 5E workspace · Only approved classmates can view notebook pages.
          </p>
        </div>
      </div>
    </div>
  );
}
