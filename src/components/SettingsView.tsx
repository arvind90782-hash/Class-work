import React, { useState } from 'react';
import { Camera, Check, CheckCircle2, Copy, Eye, EyeOff, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import type { AuthSessionResponse } from '../types/classwork';
import { api } from '../services/api';
import { formatIstTimestamp } from '../utils/academicDate';
import { SchoolEmblem } from './ui/SchoolEmblem';

export function SettingsView({
  session,
  onLogout,
  onRefreshSession,
}: {
  session: AuthSessionResponse;
  onLogout: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
}) {
  const user = session.user!;
  const [profile, setProfile] = useState(user);
  const [profilePhoto, setProfilePhoto] = useState<File | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);

  const minPwLen = user.role === 'owner' ? 8 : 6;

  React.useEffect(() => {
    let active = true;
    api.getMyProfile().then(({ profile: saved }) => {
      if (active) setProfile(saved);
    }).catch((err) => {
      if (active) setProfileError(err instanceof Error ? err.message : 'Unable to load your profile.');
    });
    return () => { active = false; };
  }, [user.id]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileBusy(true);
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const { profile: saved } = await api.updateMyProfile({
        display_name: profile.display_name,
        contact: profile.contact?.trim() || null,
      });
      setProfile(saved);
      setProfileSuccess('Your profile details are saved. Only you and the archive owner can view them.');
      onRefreshSession().catch(() => undefined);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to save your profile.');
    } finally {
      setProfileBusy(false);
    }
  }

  async function handleUploadProfilePhoto() {
    if (!profilePhoto) return;
    if (profilePhoto.size > 3 * 1024 * 1024) {
      setProfileError('Profile photos must be 3 MB or smaller.');
      return;
    }
    setProfileBusy(true);
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const { profile: saved } = await api.uploadMyProfilePhoto(profilePhoto);
      setProfile(saved);
      setProfilePhoto(null);
      await onRefreshSession();
      setProfileSuccess('Profile photo updated.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to upload profile photo.');
    } finally {
      setProfileBusy(false);
    }
  }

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

  function handleCopyInviteCode() {
    if (!session.classInfo.invite_code) return;
    navigator.clipboard.writeText(session.classInfo.invite_code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2500);
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-center gap-3.5">
        <SchoolEmblem size="md" />
        <div>
          <p className="text-xs font-semibold text-[#B45309]">
            संग्रह · Account &amp; Archive Settings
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

      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-5">
        <div>
          <h2 className="text-base font-bold text-[#603132]">My Private Profile</h2>
          <p className="mt-1 text-xs text-[#6B5E58]">Only you can view and edit this profile. The class owner can view your contact details for class administration.</p>
        </div>
        {profileError ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{profileError}</div> : null}
        {profileSuccess ? <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800">{profileSuccess}</div> : null}
        <div className="flex items-center gap-4">
          <div className="h-20 w-20 overflow-hidden rounded-full border border-[#E8E0D5] bg-[#F7F1E8] flex items-center justify-center text-2xl font-bold text-[#603132]">
            {profile.profile_photo_url ? <img src={profile.profile_photo_url} alt="Your profile" className="h-full w-full object-cover" /> : profile.display_name.slice(0, 1).toUpperCase()}
          </div>
          <div className="space-y-2">
            <label htmlFor="profile-photo-file" className="block text-xs font-medium text-slate-700">Profile photo (JPG, PNG, or WebP; max 3 MB)</label>
            <input id="profile-photo-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setProfilePhoto(e.target.files?.[0] || null)} className="block max-w-full text-xs" />
            <button type="button" disabled={!profilePhoto || profileBusy} onClick={handleUploadProfilePhoto} className="min-h-[36px] inline-flex items-center gap-2 rounded-lg bg-[#603132] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
              <Camera className="h-4 w-4" />{profileBusy ? 'Saving…' : 'Upload photo'}
            </button>
          </div>
        </div>
        <form onSubmit={handleSaveProfile} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="profile-display-name" className="block text-xs font-medium text-slate-700">Display name</label>
            <input id="profile-display-name" required minLength={2} maxLength={80} value={profile.display_name} onChange={(e) => setProfile((p) => ({ ...p, display_name: e.target.value }))} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 text-sm" />
          </div>
          <div>
            <label htmlFor="profile-contact" className="block text-xs font-medium text-slate-700">Your email or phone (optional)</label>
            <input id="profile-contact" value={profile.contact || ''} onChange={(e) => setProfile((p) => ({ ...p, contact: e.target.value }))} className="mt-1 w-full min-h-[40px] rounded-lg border border-[#E8E0D5] px-3 text-sm" />
          </div>
          {profile.email && !profile.email.endsWith('@class5.classwork.local') ? (
            <div className="sm:col-span-2">
              <span className="block text-xs font-medium text-slate-700">Sign-in email (private to you)</span>
              <span className="mt-1 block text-sm text-slate-600 break-all">{profile.email}</span>
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <button type="submit" disabled={profileBusy} className="min-h-[40px] rounded-lg bg-[#603132] px-4 py-2 text-xs font-medium text-white disabled:opacity-50">{profileBusy ? 'Saving…' : 'Save profile details'}</button>
          </div>
        </form>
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
            <div className="relative mt-1.5">
              <input
                id="settings-current-pw"
                type={showCurrentPassword ? 'text' : 'password'}
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                className="w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 pr-11 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPassword((prev) => !prev)}
                aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C7B73] hover:text-[#603132] transition-colors"
              >
                {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="settings-new-pw" className="block text-xs font-medium text-[#4A3E3A]">
              New Password (min {minPwLen} chars)
            </label>
            <div className="relative mt-1.5">
              <input
                id="settings-new-pw"
                type={showNewPassword ? 'text' : 'password'}
                required
                minLength={minPwLen}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Choose new password"
                className="w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 pr-11 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((prev) => !prev)}
                aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C7B73] hover:text-[#603132] transition-colors"
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="settings-confirm-pw" className="block text-xs font-medium text-[#4A3E3A]">
              Confirm New Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="settings-confirm-pw"
                type={showConfirmPassword ? 'text' : 'password'}
                required
                minLength={minPwLen}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full min-h-[42px] rounded-lg border border-[#E8E0D5] px-3 pr-11 py-2 text-sm text-[#2C1B1B] focus:border-[#603132] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((prev) => !prev)}
                aria-label={showConfirmPassword ? 'Hide confirmed password' : 'Show confirmed password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C7B73] hover:text-[#603132] transition-colors"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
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
              Indian Standard Time (IST)
            </dd>
          </div>
        </dl>
        {user.role === 'owner' && session.classInfo.invite_code ? (
          <div className="pt-3 border-t border-[#F2ECE3] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <p className="text-xs text-[#6B5E58]">Universal Class 5E Invite Code</p>
              <p className="mt-1 font-mono text-base font-bold text-[#603132]">
                {session.classInfo.invite_code}
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyInviteCode}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#603132] bg-[#FAF8F5] border border-[#D7B56D] hover:bg-[#F5EFE6] rounded-lg transition-colors whitespace-nowrap self-start sm:self-auto"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-[#128807]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCode ? 'Copied to Clipboard' : 'Copy Invite Code'}</span>
            </button>
          </div>
        ) : null}
      </section>

      {/* Archive Security & Privacy Safeguards */}
      <section className="rounded-xl border border-[#E8E0D5] bg-white p-6 space-y-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-[#128807] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-bold text-[#603132]">
              Archive Security &amp; Privacy Safeguards
            </h2>
            <p className="mt-1 text-xs text-[#6B5E58] leading-relaxed">
              संग्रह is built with privacy-by-design principles for Class 5E students.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-xs">
          <div className="rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Private Encrypted Storage</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Notebook photographs and PDF archives use time-limited signed links. No files are accessible publicly.
            </p>
          </div>
          <div className="rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Minimum Data Collection</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Only student roll numbers and display names are stored. No phone numbers, home addresses, or trackers.
            </p>
          </div>
          <div className="rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Server-Verified Authentication</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Accounts use salted scrypt cryptographic hashing. Only approved Class 5E students can enter.
            </p>
          </div>
          <div className="rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Independent Student Project</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Operated independently by Class 5E students of KV New Cantt Prayagraj. Not an official school or KVS portal.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
