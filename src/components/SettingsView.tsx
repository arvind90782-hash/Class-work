import React, { useRef, useState } from 'react';
import {
  Award,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Crop,
  Eye,
  EyeOff,
  ImagePlus,
  KeyRound,
  LogOut,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trophy,
} from 'lucide-react';
import type { AuthSessionResponse, ScoreboardEntry } from '../types/classwork';
import { api, invalidateApiCache, resolveApiUrl } from '../services/api';
import { formatIstTimestamp } from '../utils/academicDate';
import { prepareNotebookImage } from '../utils/imageCompressor';
import { SchoolEmblem } from './ui/SchoolEmblem';
import { ImageCropModal } from './ui/ImageCropModal';

const UI_THEMES: Array<{ id: string; label: string; primary: string; tint: string }> = [
  { id: 'classic', label: 'KVS Maroon', primary: '#603132', tint: '#FBF6EA' },
  { id: 'lavender', label: 'Soft Lavender', primary: '#523A78', tint: '#E6E0F8' },
  { id: 'mint', label: 'Mint Sage', primary: '#1B5E3A', tint: '#D9F2D0' },
  { id: 'saffron', label: 'Warm Saffron', primary: '#7B341E', tint: '#FFE6C9' },
];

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
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [myScoreEntry, setMyScoreEntry] = useState<ScoreboardEntry | null>(null);
  const [activeTheme, setActiveTheme] = useState<string>(() => {
    try {
      return localStorage.getItem('sangrah_ui_theme') || 'classic';
    } catch {
      return 'classic';
    }
  });
  const [readerPref, setReaderPref] = useState<'flip' | 'continuous'>(() => {
    try {
      return localStorage.getItem('sangrah_reader_layout') === 'continuous' ? 'continuous' : 'flip';
    } catch {
      return 'flip';
    }
  });
  const [cacheRefreshed, setCacheRefreshed] = useState(false);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  const [cropSource, setCropSource] = useState<{ url: string; name: string } | null>(null);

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
    api.listScoreboard().then(({ scoreboard }) => {
      if (!active) return;
      const mine = scoreboard.find((s) => s.student_id === user.id) ?? null;
      setMyScoreEntry(mine);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [user.id]);

  function handleSelectTheme(themeId: string) {
    setActiveTheme(themeId);
    try {
      localStorage.setItem('sangrah_ui_theme', themeId);
    } catch {
      // ignore storage errors
    }
    document.documentElement.dataset.theme = themeId;
  }

  function handleSelectReaderPref(mode: 'flip' | 'continuous') {
    setReaderPref(mode);
    try {
      localStorage.setItem('sangrah_reader_layout', mode);
    } catch {
      // ignore
    }
  }

  function handleClearOfflineCache() {
    invalidateApiCache();
    try {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith('sangrah_dash_v2_')) localStorage.removeItem(k);
      }
    } catch {
      // ignore
    }
    setCacheRefreshed(true);
    setTimeout(() => setCacheRefreshed(false), 2500);
  }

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

  async function handlePickedPhoto(rawFile: File | null) {
    if (!rawFile) return;
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const prepared = await prepareNotebookImage(rawFile);
      setCropSource({ url: prepared.previewUrl, name: prepared.originalName });
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Choose a valid JPG, PNG, or WebP photo.');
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
      setPhotoPreviewUrl(null);
      invalidateApiCache();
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

      <section className="bento-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#1E1414]">My Profile &amp; Photo</h2>
            <p className="mt-1 text-xs text-[#6B5E58]">
              Upload a clear portrait from Camera or Gallery. Only you and the admin see private details.
            </p>
          </div>
          {myScoreEntry ? (
            <div className="inline-flex items-center gap-2 rounded-full border-[1.5px] border-[#1E1414] bg-[#D9F2D0] px-3 py-1 text-xs font-bold text-[#1E1414] shadow-[2px_2px_0px_#1E1414]">
              <Trophy className="w-3.5 h-3.5 text-[#9A3412]" />
              <span>Rank #{myScoreEntry.rank} · {myScoreEntry.score_points} pts</span>
              {myScoreEntry.badge_title ? (
                <span className="inline-flex items-center gap-0.5 text-[#128807]">
                  <Award className="w-3 h-3" /> {myScoreEntry.badge_title}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        {profileError ? <div role="alert" className="rounded-xl border-[1.5px] border-red-800 bg-red-50 px-3 py-2 text-xs font-semibold text-red-900">{profileError}</div> : null}
        {profileSuccess ? <div role="status" className="rounded-xl border-[1.5px] border-[#128807] bg-[#D9F2D0] px-3 py-2 text-xs font-semibold text-[#123E10]">{profileSuccess}</div> : null}

        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="h-22 w-22 overflow-hidden rounded-full border-[1.5px] border-[#1E1414] bg-[#E6E0F8] shadow-[2.5px_2.5px_0px_#1E1414] flex items-center justify-center text-2xl font-bold text-[#1E1414] shrink-0">
            {photoPreviewUrl || profile.profile_photo_url ? (
              <img
                src={photoPreviewUrl || resolveApiUrl(profile.profile_photo_url!)}
                alt="Your profile"
                className="h-full w-full object-cover"
              />
            ) : (
              profile.display_name.slice(0, 1).toUpperCase()
            )}
          </div>
          <div className="space-y-2.5 flex-1">
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => void handlePickedPhoto(e.target.files?.[0] || null)}
              className="hidden"
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="user"
              onChange={(e) => void handlePickedPhoto(e.target.files?.[0] || null)}
              className="hidden"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="bento-btn min-h-[38px] inline-flex items-center gap-1.5 bg-[#FBF6EA] text-[#1E1414] px-3.5 py-1.5 text-xs"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>Take Selfie</span>
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="bento-btn min-h-[38px] inline-flex items-center gap-1.5 bg-[#E6E0F8] text-[#1E1414] px-3.5 py-1.5 text-xs"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                <span>Choose Photo</span>
              </button>
              {profilePhoto ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      photoPreviewUrl &&
                      setCropSource({ url: photoPreviewUrl, name: profilePhoto.name })
                    }
                    className="bento-btn min-h-[38px] inline-flex items-center gap-1.5 bg-white text-[#603132] px-3.5 py-1.5 text-xs"
                  >
                    <Crop className="h-3.5 w-3.5" />
                    <span>Crop Again</span>
                  </button>
                  <button
                    type="button"
                    disabled={profileBusy}
                    onClick={handleUploadProfilePhoto}
                    className="bento-btn min-h-[38px] inline-flex items-center gap-1.5 bg-[#128807] text-white px-4 py-1.5 text-xs disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{profileBusy ? 'Saving…' : 'Save New Photo'}</span>
                  </button>
                </>
              ) : null}
            </div>
            <p className="text-[11px] text-[#6B5E58]">
              Photos are compressed automatically for fast saving on mobile.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveProfile} className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label htmlFor="profile-display-name" className="block text-xs font-bold text-[#1E1414]">Display name</label>
            <input id="profile-display-name" required minLength={2} maxLength={80} value={profile.display_name} onChange={(e) => setProfile((p) => ({ ...p, display_name: e.target.value }))} className="mt-1 w-full min-h-[40px] rounded-xl border-[1.5px] border-[#1E1414] bg-[#FAF8F5] px-3 text-sm font-medium" />
          </div>
          <div>
            <label htmlFor="profile-contact" className="block text-xs font-bold text-[#1E1414]">Your email or phone (optional)</label>
            <input id="profile-contact" value={profile.contact || ''} onChange={(e) => setProfile((p) => ({ ...p, contact: e.target.value }))} className="mt-1 w-full min-h-[40px] rounded-xl border-[1.5px] border-[#1E1414] bg-[#FAF8F5] px-3 text-sm font-medium" />
          </div>
          {profile.email && !profile.email.endsWith('@class5.classwork.local') ? (
            <div className="sm:col-span-2">
              <span className="block text-xs font-bold text-[#1E1414]">Sign-in email (private to you)</span>
              <span className="mt-1 block text-sm text-[#4A3634] break-all">{profile.email}</span>
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <button type="submit" disabled={profileBusy} className="bento-btn min-h-[40px] bg-[var(--sangrah-primary,#603132)] px-4 py-2 text-xs text-white disabled:opacity-50">{profileBusy ? 'Saving…' : 'Save profile details'}</button>
          </div>
        </form>
      </section>

      {/* UI Colour Theme & Student Study Preferences */}
      <section className="bento-card p-5 sm:p-6 space-y-5">
        <div className="flex items-start gap-3">
          <span className="w-9 h-9 rounded-xl bg-[#E6E0F8] border-[1.5px] border-[#1E1414] flex items-center justify-center shrink-0">
            <Palette className="w-4 h-4 text-[#1E1414]" />
          </span>
          <div>
            <h2 className="font-display text-base font-bold text-[#1E1414]">App Colour Theme &amp; Study Tools</h2>
            <p className="mt-0.5 text-xs text-[#6B5E58]">
              Pick your favorite pastel accent color and default notebook reading layout.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {UI_THEMES.map((t) => {
            const selected = activeTheme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => handleSelectTheme(t.id)}
                className={`rounded-2xl border-[1.5px] border-[#1E1414] p-3 text-left transition-all ${
                  selected ? 'shadow-[3px_3px_0px_#1E1414] -translate-y-0.5' : 'bg-[#FFFDF9] opacity-85 hover:opacity-100'
                }`}
                style={{ backgroundColor: t.tint }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="w-5 h-5 rounded-full border-[1.5px] border-[#1E1414]"
                    style={{ backgroundColor: t.primary }}
                  />
                  {selected ? <Check className="w-4 h-4 text-[#1E1414]" /> : null}
                </div>
                <p className="mt-2 text-xs font-bold text-[#1E1414]">{t.label}</p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#1E1414]/15">
          <div className="rounded-2xl border-[1.5px] border-[#1E1414] bg-[#FAF8F5] p-3.5 space-y-2">
            <p className="text-xs font-bold text-[#1E1414] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#FF9939]" />
              <span>Default Notebook Reader View</span>
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleSelectReaderPref('flip')}
                className={`bento-pill px-3 py-1 text-xs font-bold ${
                  readerPref === 'flip' ? 'bg-[var(--sangrah-primary,#603132)] text-white' : 'bg-white text-[#1E1414]'
                }`}
              >
                Single Page
              </button>
              <button
                type="button"
                onClick={() => handleSelectReaderPref('continuous')}
                className={`bento-pill px-3 py-1 text-xs font-bold ${
                  readerPref === 'continuous' ? 'bg-[var(--sangrah-primary,#603132)] text-white' : 'bg-white text-[#1E1414]'
                }`}
              >
                Continuous Scroll
              </button>
            </div>
          </div>

          <div className="rounded-2xl border-[1.5px] border-[#1E1414] bg-[#FAF8F5] p-3.5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-[#1E1414]">Offline Cache</p>
              <p className="text-[11px] text-[#6B5E58]">Clear cached cards if pages look old.</p>
            </div>
            <button
              type="button"
              onClick={handleClearOfflineCache}
              className="bento-btn min-h-[36px] inline-flex items-center gap-1.5 bg-[#D9F2D0] text-[#1E1414] px-3 py-1.5 text-xs shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{cacheRefreshed ? 'Cleared!' : 'Refresh'}</span>
            </button>
          </div>
        </div>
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
          <div className="rounded-2xl border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Private Class Storage</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Notebook photos and PDFs stay private inside Class 5E and are never shared publicly.
            </p>
          </div>
          <div className="rounded-2xl border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Only Essential Details</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Only student names and roll numbers are shown so classmates know whose notebook page they are reading.
            </p>
          </div>
          <div className="rounded-2xl border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Approved Classmates Only</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Every new student request is checked by the Class 5E owner before notebook pages unlock.
            </p>
          </div>
          <div className="rounded-2xl border border-[#E8E0D5] bg-[#FAF8F5] p-3.5 space-y-1">
            <p className="font-semibold text-[#603132]">Independent Student Project</p>
            <p className="text-[#6B5E58] leading-relaxed">
              Built by Class 5E students of KV New Cantt Prayagraj. Not an official school or KVS portal.
            </p>
          </div>
        </div>
      </section>
      <ImageCropModal
        open={Boolean(cropSource)}
        imageSrc={cropSource?.url ?? null}
        fileName={cropSource?.name ?? 'profile.jpg'}
        mode="circle"
        title="Crop & Zoom Profile Photo"
        onCancel={() => setCropSource(null)}
        onConfirm={(res) => {
          setProfilePhoto(res.file);
          setPhotoPreviewUrl(res.previewUrl);
          setCropSource(null);
        }}
      />
    </div>
  );
}
