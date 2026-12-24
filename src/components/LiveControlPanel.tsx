import React, { useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  ImagePlus,
  LayoutGrid,
  Palette,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { SubjectRecord } from '../types/classwork';
import { api, resolveApiUrl } from '../services/api';
import {
  DEFAULT_LIVE_APP_CONFIG,
  type CustomHomeSection,
  type LiveAppConfig,
} from '../utils/appConfig';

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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadTarget = useRef<string>('');

  async function handleUploadImage(file: File | null, targetKey: string) {
    if (!file) return;
    setUploadingKey(targetKey);
    try {
      const res = await api.uploadAppConfigImage(file);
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
      }
      onToast('success', 'Image uploaded! Click "Save & Go Live" to publish.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Image upload failed');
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

  async function handleSave() {
    setSaving(true);
    try {
      const res = await api.updateAppConfig(draft);
      setDraft(res.config);
      onConfigSaved(res.config);
      onToast('success', 'Live changes published! All users update in real time.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Failed to save live config');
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
            Change text, logo, subject covers, buttons, sections, theme, or push an in-app update banner in real time.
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

      {/* 1. Brand, Logo, Greeting & Hero Banner */}
      <div className="bento-card p-5 space-y-4">
        <h4 className="font-display text-sm font-bold text-[#1E1414]">1. Brand, Greeting &amp; Logo</h4>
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
          <div className="rounded-xl border border-[#E8E0D5] p-3 space-y-2 bg-[#FAF8F5]">
            <label className="block text-xs font-bold text-[#4A3634]">Custom Logo URL</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.logo_url || ''}
                onChange={(e) => setDraft((p) => ({ ...p, logo_url: e.target.value.trim() || null }))}
                placeholder="Default KVS Emblem"
                className="flex-1 min-w-0 h-9 rounded-lg border border-[#D8CBB8] px-2.5 text-xs bg-white"
              />
              <button
                type="button"
                disabled={uploadingKey === 'logo'}
                onClick={() => triggerUpload('logo')}
                className="bento-pill px-3 h-9 bg-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{uploadingKey === 'logo' ? '…' : 'Upload'}</span>
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[#E8E0D5] p-3 space-y-2 bg-[#FAF8F5]">
            <label className="block text-xs font-bold text-[#4A3634]">Hero Background Image</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.hero_banner_url || ''}
                onChange={(e) => setDraft((p) => ({ ...p, hero_banner_url: e.target.value.trim() || null }))}
                placeholder="Default school facade"
                className="flex-1 min-w-0 h-9 rounded-lg border border-[#D8CBB8] px-2.5 text-xs bg-white"
              />
              <button
                type="button"
                disabled={uploadingKey === 'hero'}
                onClick={() => triggerUpload('hero')}
                className="bento-pill px-3 h-9 bg-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
              >
                <ImagePlus className="w-3.5 h-3.5" />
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

      {/* 3. Subject Cover Images */}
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
            return (
              <div key={s.id} className="rounded-xl border border-[#E8E0D5] bg-[#FAF8F5] p-3 space-y-2">
                <p className="text-xs font-bold text-[#1E1414]">{s.short_name || s.name} ({s.code})</p>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={draft.subject_covers[s.code] || ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        subject_covers: { ...p.subject_covers, [s.code]: e.target.value },
                      }))
                    }
                    placeholder="Default cover"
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
        <h4 className="font-display text-sm font-bold text-[#1E1414]">5. In-App Version Update Banner</h4>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-[#4A3634] mb-1">Latest Version (e.g. 1.0.17)</label>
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
        <div className="flex flex-wrap items-center justify-between gap-2">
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
            <span>Force Update Banner (cannot dismiss)</span>
          </label>
          <button
            type="button"
            onClick={() => setDraft(DEFAULT_LIVE_APP_CONFIG)}
            className="text-xs font-semibold text-red-700 underline"
          >
            Reset Defaults
          </button>
        </div>
      </div>
    </section>
  );
}
