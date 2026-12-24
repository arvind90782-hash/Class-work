import React, { useEffect, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  ImagePlus,
  LayoutGrid,
  Palette,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { SubjectRecord } from '../types/classwork';
import kvsEmblem from '../assets/images/kvs_emblem.jpg';
import userSchoolHero from '../assets/images/user_school_hero.png';
import emptyArchiveBooks from '../assets/images/empty_archive_books_1796037651926.jpg';
import kvsCampusHero from '../assets/images/kvs_campus_hero_1796037651996.jpg';
import studentNotebookDesk from '../assets/images/student_notebook_desk_1796037650764.jpg';
import coverEng from '../assets/subjects/eng.jpg';
import coverEvs from '../assets/subjects/evs.jpg';
import coverMat from '../assets/subjects/mat.jpg';
import coverCmp from '../assets/subjects/cmp.jpg';
import { api, resolveApiUrl } from '../services/api';
import { prepareNotebookImage } from '../utils/imageCompressor';
import {
  DEFAULT_LIVE_APP_CONFIG,
  type CustomHomeSection,
  type LiveAppConfig,
  type NoticeBanner,
} from '../utils/appConfig';

function getDefaultSubjectCover(code: string): string {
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

export function LiveControlPanel({
  config,
  subjects,
  onConfigSaved,
  onToast,
}: {
  config: LiveAppConfig;
  subjects: SubjectRecord[];
  onConfigSaved: (next: LiveAppConfig) => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [draft, setDraft] = useState<LiveAppConfig>(() => config);
  const [saving, setSaving] = useState(false);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelSuccess, setPanelSuccess] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadTarget = useRef<string>('');

  useEffect(() => {
    setDraft(config);
  }, [config.version]);

  async function handleUploadImage(file: File | null, targetKey: string) {
    if (!file) return;
    setUploadingKey(targetKey);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const prepared = await prepareNotebookImage(file);
      const res = await api.uploadAppConfigImage(prepared.file);
      const url = resolveApiUrl(res.url);
      if (targetKey === 'logo') {
        setDraft((p) => ({ ...p, logo_url: url }));
      } else if (targetKey === 'hero') {
        setDraft((p) => ({ ...p, hero_banner_url: url }));
      } else if (targetKey.startsWith('subject:')) {
        const code = targetKey.slice('subject:'.length);
        setDraft((p) => ({
          ...p,
          subject_covers: { ...p.subject_covers, [code]: url },
        }));
      } else if (targetKey.startsWith('section:')) {
        const id = targetKey.slice('section:'.length);
        setDraft((p) => ({
          ...p,
          custom_sections: p.custom_sections.map((s) =>
            s.id === id ? { ...s, image_url: url } : s
          ),
        }));
      } else if (targetKey.startsWith('notice:')) {
        const noticeId = targetKey.slice('notice:'.length);
        setDraft((p) => ({
          ...p,
          notice_banners: (p.notice_banners || []).map((b) =>
            b.id === noticeId ? { ...b, image_url: url } : b
          ),
        }));
      }
      setPanelSuccess('Image uploaded! Preview updated below — click "Save & Go Live" to publish.');
      onToast('success', 'Image uploaded! Click "Save & Go Live" to publish.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image upload failed';
      setPanelError(msg);
      onToast('error', msg);
    } finally {
      setUploadingKey(null);
    }
  }

  function triggerUpload(targetKey: string) {
    pendingUploadTarget.current = targetKey;
    fileInputRef.current?.click();
  }

  function addCustomSection() {
    const newSec: CustomHomeSection = {
      id: `sec-${Date.now()}`,
      title: 'New Announcement',
      body: 'Write your message for Class 5E students here.',
      image_url: null,
      button_label: null,
      button_url: null,
      bg_color: '#FBF6EA',
      enabled: true,
    };
    setDraft((p) => ({ ...p, custom_sections: [...p.custom_sections, newSec] }));
  }

  function addNoticeBanner() {
    const newBanner: NoticeBanner = {
      id: `notice-${Date.now()}`,
      enabled: true,
      title: 'Important Class Notice',
      message: 'Write your announcement, exam date, or resource link here.',
      image_url: null,
      link_url: '',
      link_label: 'Open Link',
      tone: 'maroon',
      dismissible: true,
    };
    setDraft((p) => ({
      ...p,
      notice_banners: [...(p.notice_banners || []), newBanner],
    }));
  }

  async function handleSave() {
    setSaving(true);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const cleanPayload: LiveAppConfig = {
        ...draft,
        brand_name: draft.brand_name.trim() || 'संग्रह',
        brand_subtitle: draft.brand_subtitle.trim() || 'KV New Cantt · Class 5E',
        hero_greeting_prefix: draft.hero_greeting_prefix.trim() || 'Namaste,',
        hero_tagline: draft.hero_tagline.trim(),
        logo_url: draft.logo_url?.trim() || null,
        hero_banner_url: draft.hero_banner_url?.trim() || null,
        custom_sections: draft.custom_sections.map((s) => ({
          ...s,
          title: s.title.trim() || 'Notice',
          body: s.body.trim(),
          button_label: s.button_label?.trim() || null,
          button_url: s.button_url?.trim() || null,
          image_url: s.image_url?.trim() || null,
        })),
        notice_banners: (draft.notice_banners || []).map((b) => ({
          ...b,
          title: b.title.trim(),
          message: b.message.trim(),
          link_url: b.link_url?.trim() || null,
          link_label: b.link_label?.trim() || null,
          image_url: b.image_url?.trim() || null,
        })),
        app_release: {
          ...draft.app_release,
          latest_version: draft.app_release.latest_version.trim() || '1.0.19',
          apk_url: draft.app_release.apk_url.trim(),
          release_notes: draft.app_release.release_notes.trim(),
          button_label: draft.app_release.button_label?.trim() || 'Update Now',
          banner_enabled: draft.app_release.banner_enabled !== false,
          dismissible: draft.app_release.dismissible !== false,
          banner_style: draft.app_release.banner_style || 'amber',
        },
      };
      const res = await api.updateAppConfig(cleanPayload);
      setDraft(res.config);
      onConfigSaved(res.config);
      setPanelSuccess('Live changes published! All users update automatically without redeploying.');
      onToast('success', 'Live changes published! All users update in real time.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save live config';
      setPanelError(msg);
      onToast('error', msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0] || null;
          e.currentTarget.value = '';
          void handleUploadImage(f, pendingUploadTarget.current);
        }}
      />

      <div className="bento-card p-4 sm:p-5 bg-[#FBF6EA] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-bold text-[#1E1414] flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#FF9939]" />
            <span>Live App &amp; Website Control (No Redeploy Needed)</span>
          </h3>
          <p className="text-xs text-[#6B5E58] mt-0.5">
            Preview current active images and edit text, logo, subject covers, buttons, sections, theme, or updates live.
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="bento-btn min-h-[40px] inline-flex items-center gap-2 bg-[#128807] text-white px-5 py-2 text-xs disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          <span>{saving ? 'Publishing…' : 'Save & Go Live'}</span>
        </button>
      </div>

      {panelError ? (
        <div role="alert" className="rounded-xl border-[1.5px] border-red-800 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-900">
          {panelError}
        </div>
      ) : null}
      {panelSuccess ? (
        <div role="status" className="rounded-xl border-[1.5px] border-[#128807] bg-[#D9F2D0] px-4 py-2.5 text-xs font-semibold text-[#123E10]">
          {panelSuccess}
        </div>
      ) : null}

      {/* 1. Brand, Logo, Greeting & Hero Banner (with LIVE CURRENT PREVIEWS) */}
      <div className="bento-card p-5 space-y-4">
        <h4 className="font-display text-sm font-bold text-[#1E1414]">1. Brand, Greeting, Logo &amp; Hero Image</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-[#4A3634] mb-1">App / Site Title</label>
            <input
              type="text"
              value={draft.brand_name}
              onChange={(e) => setDraft((p) => ({ ...p, brand_name: e.target.value }))}
              className="w-full min-h-[38px] rounded-xl border-[1.5px] border-[#1E1414] px-3 text-sm bg-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#4A3634] mb-1">School Subtitle</label>
            <input
              type="text"
              value={draft.brand_subtitle}
              onChange={(e) => setDraft((p) => ({ ...p, brand_subtitle: e.target.value }))}
              className="w-full min-h-[38px] rounded-xl border-[1.5px] border-[#1E1414] px-3 text-sm bg-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#4A3634] mb-1">Hero Greeting Prefix</label>
            <input
              type="text"
              value={draft.hero_greeting_prefix}
              onChange={(e) => setDraft((p) => ({ ...p, hero_greeting_prefix: e.target.value }))}
              placeholder="Namaste, / Good Morning,"
              className="w-full min-h-[38px] rounded-xl border-[1.5px] border-[#1E1414] px-3 text-sm bg-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#4A3634] mb-1">Hero Tagline</label>
            <input
              type="text"
              value={draft.hero_tagline}
              onChange={(e) => setDraft((p) => ({ ...p, hero_tagline: e.target.value }))}
              className="w-full min-h-[38px] rounded-xl border-[1.5px] border-[#1E1414] px-3 text-sm bg-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {/* Current Logo Preview + Upload */}
          <div className="rounded-xl border-[1.5px] border-[#1E1414] p-3 space-y-2.5 bg-[#FAF8F5]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src={draft.logo_url || kvsEmblem}
                  alt="Current app logo"
                  className="w-12 h-12 rounded-xl object-cover border-[1.5px] border-[#1E1414] bg-white shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#1E1414]">Current Logo</p>
                  <span
                    className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      draft.logo_url ? 'bg-[#D9F2D0] text-[#123E10]' : 'bg-[#E6E0F8] text-[#2D2246]'
                    }`}
                  >
                    {draft.logo_url ? 'Custom Live' : 'Default KVS Emblem'}
                  </span>
                </div>
              </div>
              {draft.logo_url ? (
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, logo_url: null }))}
                  className="text-[11px] font-bold text-red-700 inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" /> Reset
                </button>
              ) : null}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.logo_url || ''}
                onChange={(e) => setDraft((p) => ({ ...p, logo_url: e.target.value.trim() || null }))}
                placeholder="Or paste image URL"
                className="flex-1 min-w-0 h-8 rounded-lg border border-[#D8CBB8] px-2.5 text-xs bg-white"
              />
              <button
                type="button"
                disabled={uploadingKey === 'logo'}
                onClick={() => triggerUpload('logo')}
                className="bento-pill px-3 h-8 bg-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
              >
                <Upload className="w-3 h-3" />
                <span>{uploadingKey === 'logo' ? '…' : 'Upload'}</span>
              </button>
            </div>
          </div>

          {/* Current Hero Banner Preview + Upload */}
          <div className="rounded-xl border-[1.5px] border-[#1E1414] p-3 space-y-2.5 bg-[#FAF8F5]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src={draft.hero_banner_url || userSchoolHero}
                  alt="Current hero banner"
                  className="w-16 h-12 rounded-xl object-cover border-[1.5px] border-[#1E1414] bg-white shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#1E1414]">Current Hero Banner</p>
                  <span
                    className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      draft.hero_banner_url ? 'bg-[#D9F2D0] text-[#123E10]' : 'bg-[#E6E0F8] text-[#2D2246]'
                    }`}
                  >
                    {draft.hero_banner_url ? 'Custom Live' : 'Default School Photo'}
                  </span>
                </div>
              </div>
              {draft.hero_banner_url ? (
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, hero_banner_url: null }))}
                  className="text-[11px] font-bold text-red-700 inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" /> Reset
                </button>
              ) : null}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.hero_banner_url || ''}
                onChange={(e) => setDraft((p) => ({ ...p, hero_banner_url: e.target.value.trim() || null }))}
                placeholder="Or paste image URL"
                className="flex-1 min-w-0 h-8 rounded-lg border border-[#D8CBB8] px-2.5 text-xs bg-white"
              />
              <button
                type="button"
                disabled={uploadingKey === 'hero'}
                onClick={() => triggerUpload('hero')}
                className="bento-pill px-3 h-8 bg-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
              >
                <ImagePlus className="w-3 h-3" />
                <span>{uploadingKey === 'hero' ? '…' : 'Upload'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Button Labels & Visibility Toggles */}
      <div className="bento-card p-5 space-y-4">
        <h4 className="font-display text-sm font-bold text-[#1E1414] flex items-center gap-2">
          <LayoutGrid className="w-4 h-4 text-[#603132]" />
          <span>2. Rename Buttons / Headings &amp; Show / Hide Sections</span>
        </h4>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {(
            [
              ['upload_button', 'Upload Button Text'],
              ['notebooks_heading', 'Notebooks Section Heading'],
              ['scoreboard_heading', 'Scoreboard Heading'],
              ['recent_uploads_heading', 'My Uploads Heading'],
              ['campus_banner_title', 'Banner Heading'],
              ['campus_banner_button', 'Banner Button Text'],
            ] as const
          ).map(([key, label]) => (
            <div key={key}>
              <label className="block text-[11px] font-bold text-[#4A3634] mb-1">{label}</label>
              <input
                type="text"
                value={draft.labels[key]}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    labels: { ...p.labels, [key]: e.target.value },
                  }))
                }
                className="w-full h-9 rounded-xl border-[1.5px] border-[#1E1414] px-3 text-xs bg-white"
              />
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 pt-2">
          {(
            [
              ['show_upload_button', 'Show Upload Button'],
              ['show_scoreboard', 'Show Scoreboard'],
              ['show_campus_banner', 'Show Campus Banner'],
              ['show_recent_pdfs', 'Show Ready PDFs'],
              ['show_past_days', 'Show Past School Days'],
              ['show_feedback_nav', 'Show Feedback Tab'],
            ] as const
          ).map(([key, label]) => {
            const on = draft.visibility[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    visibility: { ...p.visibility, [key]: !on },
                  }))
                }
                className={`bento-pill px-3 py-1.5 text-xs font-bold inline-flex items-center gap-1.5 ${
                  on ? 'bg-[#D9F2D0] text-[#1E1414]' : 'bg-zinc-100 text-zinc-500'
                }`}
              >
                {on ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Subject Cover Images (WITH LIVE CURRENT THUMBNAILS) */}
      <div className="bento-card p-5 space-y-3">
        <h4 className="font-display text-sm font-bold text-[#1E1414] flex items-center gap-2">
          <Palette className="w-4 h-4 text-[#523A78]" />
          <span>3. Subject Cover Images &amp; Default Theme</span>
        </h4>
        <div className="flex flex-wrap gap-2 pb-2">
          {(['classic', 'lavender', 'mint', 'saffron'] as const).map((th) => (
            <button
              key={th}
              type="button"
              onClick={() => setDraft((p) => ({ ...p, default_theme: th }))}
              className={`bento-pill px-3 py-1 text-xs font-bold capitalize ${
                draft.default_theme === th ? 'bg-[#603132] text-white' : 'bg-white text-[#1E1414]'
              }`}
            >
              {th}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {subjects.map((s) => {
            const key = `subject:${s.code}`;
            const customUrl = draft.subject_covers[s.code];
            const previewSrc = customUrl || getDefaultSubjectCover(s.code);
            return (
              <div key={s.id} className="rounded-xl border-[1.5px] border-[#1E1414] bg-[#FAF8F5] p-3 space-y-2.5">
                <div className="flex items-center gap-2.5">
                  <img
                    src={previewSrc}
                    alt={`${s.short_name || s.name} cover`}
                    className="w-12 h-14 rounded-lg object-cover border-[1.5px] border-[#1E1414] shrink-0 bg-white"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-[#1E1414] truncate">{s.short_name || s.name} ({s.code})</p>
                    <span
                      className={`inline-flex mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        customUrl ? 'bg-[#D9F2D0] text-[#123E10]' : 'bg-[#E6E0F8] text-[#2D2246]'
                      }`}
                    >
                      {customUrl ? 'Custom Live' : 'Default Cover'}
                    </span>
                  </div>
                  {customUrl ? (
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => {
                          const next = { ...p.subject_covers };
                          delete next[s.code];
                          return { ...p, subject_covers: next };
                        })
                      }
                      aria-label={`Reset ${s.name} cover`}
                      className="text-red-700 p-1"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={customUrl || ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        subject_covers: { ...p.subject_covers, [s.code]: e.target.value },
                      }))
                    }
                    placeholder="Or paste URL"
                    className="flex-1 min-w-0 h-8 rounded-lg border border-[#D8CBB8] px-2 text-xs bg-white"
                  />
                  <button
                    type="button"
                    disabled={uploadingKey === key}
                    onClick={() => triggerUpload(key)}
                    className="bento-pill px-2.5 h-8 bg-white text-[11px] font-bold shrink-0"
                  >
                    {uploadingKey === key ? '…' : 'Upload'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Custom Home Sections / Notices */}
      <div className="bento-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-display text-sm font-bold text-[#1E1414]">4. Custom Home Sections / Notices</h4>
          <button
            type="button"
            onClick={addCustomSection}
            className="bento-btn h-8 px-3 bg-[#E6E0F8] text-[#1E1414] text-xs inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Section</span>
          </button>
        </div>

        {draft.custom_sections.length === 0 ? (
          <p className="text-xs text-[#6B5E58]">No custom sections yet. Click Add Section to push a live notice or card onto Home.</p>
        ) : (
          <div className="space-y-3">
            {draft.custom_sections.map((sec) => (
              <div key={sec.id} className="rounded-xl border-[1.5px] border-[#1E1414] p-3.5 space-y-2.5" style={{ backgroundColor: sec.bg_color || '#FBF6EA' }}>
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    value={sec.title}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        custom_sections: p.custom_sections.map((x) => (x.id === sec.id ? { ...x, title: e.target.value } : x)),
                      }))
                    }
                    className="flex-1 h-8 rounded-lg border border-[#1E1414] bg-white px-2.5 text-xs font-bold"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        custom_sections: p.custom_sections.map((x) => (x.id === sec.id ? { ...x, enabled: !x.enabled } : x)),
                      }))
                    }
                    className="bento-pill px-2.5 h-8 bg-white text-[11px] font-bold"
                  >
                    {sec.enabled ? 'Visible' : 'Hidden'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        custom_sections: p.custom_sections.filter((x) => x.id !== sec.id),
                      }))
                    }
                    className="w-8 h-8 rounded-full border border-red-300 bg-red-50 text-red-700 inline-flex items-center justify-center"
                    aria-label="Remove section"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                {sec.image_url ? (
                  <div className="flex items-center gap-2">
                    <img
                      src={sec.image_url}
                      alt={sec.title}
                      className="w-16 h-12 rounded-lg object-cover border border-[#1E1414]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          custom_sections: p.custom_sections.map((x) => (x.id === sec.id ? { ...x, image_url: null } : x)),
                        }))
                      }
                      className="text-[11px] font-bold text-red-700 underline"
                    >
                      Remove image
                    </button>
                  </div>
                ) : null}
                <textarea
                  rows={2}
                  value={sec.body}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      custom_sections: p.custom_sections.map((x) => (x.id === sec.id ? { ...x, body: e.target.value } : x)),
                    }))
                  }
                  className="w-full rounded-lg border border-[#1E1414] bg-white px-2.5 py-1.5 text-xs"
                />
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    placeholder="Button text (optional)"
                    value={sec.button_label || ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        custom_sections: p.custom_sections.map((x) => (x.id === sec.id ? { ...x, button_label: e.target.value || null } : x)),
                      }))
                    }
                    className="h-8 rounded-lg border border-[#1E1414] bg-white px-2.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Button URL (optional)"
                    value={sec.button_url || ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        custom_sections: p.custom_sections.map((x) => (x.id === sec.id ? { ...x, button_url: e.target.value || null } : x)),
                      }))
                    }
                    className="h-8 rounded-lg border border-[#1E1414] bg-white px-2.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => triggerUpload(`section:${sec.id}`)}
                    className="bento-pill h-8 bg-white text-[11px] font-bold"
                  >
                    {uploadingKey === `section:${sec.id}` ? 'Uploading…' : sec.image_url ? 'Change Image' : 'Add Image'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5. In-App Update Banner Publisher */}
      <div className="bento-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-display text-sm font-bold text-[#1E1414]">5. In-App Version Update Banner</h4>
          <label className="inline-flex items-center gap-2 text-xs font-bold text-[#1E1414]">
            <input
              type="checkbox"
              checked={draft.app_release.banner_enabled !== false}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  app_release: { ...p.app_release, banner_enabled: e.target.checked },
                }))
              }
            />
            <span>Banner Enabled</span>
          </label>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-[#4A3634] mb-1">Latest Version (e.g. 1.0.19)</label>
            <input
              type="text"
              value={draft.app_release.latest_version}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  app_release: { ...p.app_release, latest_version: e.target.value },
                }))
              }
              className="w-full h-9 rounded-xl border-[1.5px] border-[#1E1414] px-3 text-xs font-mono bg-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-bold text-[#4A3634] mb-1">APK Download URL</label>
            <input
              type="text"
              value={draft.app_release.apk_url}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  app_release: { ...p.app_release, apk_url: e.target.value },
                }))
              }
              className="w-full h-9 rounded-xl border-[1.5px] border-[#1E1414] px-3 text-xs bg-white"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-[#4A3634] mb-1">Button Label</label>
            <input
              type="text"
              value={draft.app_release.button_label || 'Update Now'}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  app_release: { ...p.app_release, button_label: e.target.value },
                }))
              }
              className="w-full h-9 rounded-xl border-[1.5px] border-[#1E1414] px-3 text-xs bg-white"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-[#4A3634] mb-1">Banner Style</label>
            <select
              value={draft.app_release.banner_style || 'amber'}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  app_release: {
                    ...p.app_release,
                    banner_style: e.target.value as LiveAppConfig['app_release']['banner_style'],
                  },
                }))
              }
              className="w-full h-9 rounded-xl border-[1.5px] border-[#1E1414] px-3 text-xs bg-white"
            >
              <option value="amber">Warm Amber</option>
              <option value="maroon">KV Maroon</option>
              <option value="blue">Sky Blue</option>
              <option value="dark">Dark Sleek</option>
            </select>
          </div>
        </div>
        <textarea
          rows={2}
          placeholder="What changed in this release?"
          value={draft.app_release.release_notes}
          onChange={(e) =>
            setDraft((p) => ({
              ...p,
              app_release: { ...p.app_release, release_notes: e.target.value },
            }))
          }
          className="w-full rounded-xl border-[1.5px] border-[#1E1414] px-3 py-2 text-xs bg-white"
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-xs font-bold text-[#1E1414]">
              <input
                type="checkbox"
                checked={draft.app_release.dismissible !== false}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    app_release: { ...p.app_release, dismissible: e.target.checked },
                  }))
                }
              />
              <span>User Can Dismiss</span>
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-[#1E1414]">
              <input
                type="checkbox"
                checked={draft.app_release.force_update}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    app_release: { ...p.app_release, force_update: e.target.checked },
                  }))
                }
              />
              <span>Force Update (mandatory)</span>
            </label>
          </div>
          <button
            type="button"
            onClick={() => setDraft(DEFAULT_LIVE_APP_CONFIG)}
            className="text-xs font-semibold text-red-700 underline"
          >
            Reset Defaults
          </button>
        </div>
      </div>

      {/* 6. Notice & Announcement Banners */}
      <div className="bento-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-display text-sm font-bold text-[#1E1414]">6. Notice Banners (Images, Links &amp; Alerts)</h4>
            <p className="text-[11px] text-[#6B5E58]">
              Publish multiple top banners with optional images, buttons, and links across both Website and App.
            </p>
          </div>
          <button
            type="button"
            onClick={addNoticeBanner}
            className="bento-pill inline-flex items-center gap-1.5 bg-[#FFF6F1] text-xs font-bold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Notice Banner</span>
          </button>
        </div>

        {(draft.notice_banners || []).length === 0 ? (
          <p className="text-xs text-[#6B5E58] italic">No notice banners yet. Click “Add Notice Banner” to create one.</p>
        ) : (
          <div className="space-y-3">
            {(draft.notice_banners || []).map((banner) => (
              <div key={banner.id} className="rounded-2xl border-[1.5px] border-[#1E1414] p-3.5 bg-[#FFFBF7] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1E1414]">
                      <input
                        type="checkbox"
                        checked={banner.enabled}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            notice_banners: (p.notice_banners || []).map((b) =>
                              b.id === banner.id ? { ...b, enabled: e.target.checked } : b
                            ),
                          }))
                        }
                      />
                      <span>Active</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#4A3634]">
                      <input
                        type="checkbox"
                        checked={banner.dismissible}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            notice_banners: (p.notice_banners || []).map((b) =>
                              b.id === banner.id ? { ...b, dismissible: e.target.checked } : b
                            ),
                          }))
                        }
                      />
                      <span>Dismissible</span>
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        notice_banners: (p.notice_banners || []).filter((b) => b.id !== banner.id),
                      }))
                    }
                    className="inline-flex items-center gap-1 text-xs font-bold text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                </div>

                {banner.image_url ? (
                  <div className="flex items-center gap-3">
                    <img
                      src={resolveApiUrl(banner.image_url)}
                      alt={banner.title}
                      className="w-16 h-16 rounded-xl object-cover border-[1.5px] border-[#1E1414] bg-white"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          notice_banners: (p.notice_banners || []).map((b) =>
                            b.id === banner.id ? { ...b, image_url: null } : b
                          ),
                        }))
                      }
                      className="text-[11px] font-bold text-red-700 underline"
                    >
                      Remove image
                    </button>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Notice title"
                    value={banner.title}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        notice_banners: (p.notice_banners || []).map((b) =>
                          b.id === banner.id ? { ...b, title: e.target.value } : b
                        ),
                      }))
                    }
                    className="h-9 rounded-xl border border-[#1E1414] bg-white px-3 text-xs font-semibold"
                  />
                  <select
                    value={banner.tone}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        notice_banners: (p.notice_banners || []).map((b) =>
                          b.id === banner.id
                            ? { ...b, tone: e.target.value as NoticeBanner['tone'] }
                            : b
                        ),
                      }))
                    }
                    className="h-9 rounded-xl border border-[#1E1414] bg-white px-3 text-xs"
                  >
                    <option value="maroon">KV Maroon</option>
                    <option value="info">Blue Info</option>
                    <option value="success">Green Success</option>
                    <option value="warning">Amber Warning</option>
                    <option value="dark">Dark Highlight</option>
                  </select>
                </div>

                <textarea
                  rows={2}
                  placeholder="Notice message or details…"
                  value={banner.message}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      notice_banners: (p.notice_banners || []).map((b) =>
                        b.id === banner.id ? { ...b, message: e.target.value } : b
                      ),
                    }))
                  }
                  className="w-full rounded-xl border border-[#1E1414] bg-white px-3 py-2 text-xs"
                />

                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    placeholder="Button text (e.g. View Circular)"
                    value={banner.link_label || ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        notice_banners: (p.notice_banners || []).map((b) =>
                          b.id === banner.id ? { ...b, link_label: e.target.value } : b
                        ),
                      }))
                    }
                    className="h-8 flex-1 min-w-[140px] rounded-lg border border-[#1E1414] bg-white px-2.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="https://… link URL"
                    value={banner.link_url || ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        notice_banners: (p.notice_banners || []).map((b) =>
                          b.id === banner.id ? { ...b, link_url: e.target.value } : b
                        ),
                      }))
                    }
                    className="h-8 flex-1 min-w-[180px] rounded-lg border border-[#1E1414] bg-white px-2.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => triggerUpload(`notice:${banner.id}`)}
                    className="bento-pill h-8 bg-white text-[11px] font-bold"
                  >
                    {uploadingKey === `notice:${banner.id}`
                      ? 'Uploading…'
                      : banner.image_url
                        ? 'Change Image'
                        : 'Add Image'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
