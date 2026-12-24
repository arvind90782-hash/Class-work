import React, { useEffect, useState } from 'react';
import { Bell, Download, ExternalLink, Sparkles, X } from 'lucide-react';
import { resolveApiUrl } from '../../services/api';
import { isNewerSemver, type LiveAppConfig, type NoticeBanner } from '../../utils/appConfig';

export const APP_CURRENT_VERSION = '1.0.19';

const DISMISSED_VERSION_KEY = 'sangrah_dismissed_update_ver_v1';
const DISMISSED_NOTICES_KEY = 'sangrah_dismissed_notices_v1';

interface AvailableUpdate {
  version: string;
  apkUrl: string;
  notes: string;
  force: boolean;
  dismissible: boolean;
  buttonLabel: string;
  style: 'amber' | 'maroon' | 'blue' | 'dark';
}

function readDismissedVersion(): string {
  try {
    return localStorage.getItem(DISMISSED_VERSION_KEY) || '';
  } catch {
    return '';
  }
}

function readDismissedNotices(): string[] {
  try {
    const raw = localStorage.getItem(DISMISSED_NOTICES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function getUpdatePalette(style: AvailableUpdate['style']) {
  switch (style) {
    case 'maroon':
      return {
        wrap: 'bg-[#F8ECEE] border-[#6B1D2A]',
        iconBg: 'bg-[#6B1D2A] text-white',
        title: 'text-[#4A141D]',
        btn: 'bg-[#6B1D2A] text-white',
      };
    case 'blue':
      return {
        wrap: 'bg-[#EAF3FF] border-[#1A5DC9]',
        iconBg: 'bg-[#1A5DC9] text-white',
        title: 'text-[#123A7A]',
        btn: 'bg-[#1A5DC9] text-white',
      };
    case 'dark':
      return {
        wrap: 'bg-[#1E1919] border-[#1E1919] text-white',
        iconBg: 'bg-[#FFE29A] text-[#1E1919]',
        title: 'text-white',
        btn: 'bg-white text-[#1E1919]',
      };
    case 'amber':
    default:
      return {
        wrap: 'bg-[#FFE6C9] border-[#1E1414]',
        iconBg: 'bg-[#FF9939] text-[#1E1414]',
        title: 'text-[#1E1414]',
        btn: 'bg-[#128807] text-white',
      };
  }
}

function getNoticeToneClasses(tone: NoticeBanner['tone']) {
  switch (tone) {
    case 'maroon':
      return 'bg-[#F8ECEE] text-[#3B1018] border-[#6B1D2A]';
    case 'success':
      return 'bg-[#ECF7EC] text-[#12451F] border-[#1B7A34]';
    case 'warning':
      return 'bg-[#FFF3DC] text-[#5C3A05] border-[#B4690E]';
    case 'dark':
      return 'bg-[#1E1919] text-white border-[#1E1919]';
    case 'info':
    default:
      return 'bg-[#EDF4FF] text-[#123978] border-[#1A5DC9]';
  }
}

export function UpdateBanner({
  config,
  isNativeApp,
}: {
  config: LiveAppConfig;
  isNativeApp: boolean;
}) {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string>(() => readDismissedVersion());
  const [dismissedNotices, setDismissedNotices] = useState<string[]>(() => readDismissedNotices());

  useEffect(() => {
    let active = true;

    async function checkForUpdate() {
      const rel = config.app_release;
      if (!isNativeApp || rel?.banner_enabled === false) {
        if (active) setUpdate(null);
        return;
      }

      const cfgVer = (rel?.latest_version || '').trim().replace(/^v/i, '');
      const force = Boolean(rel?.force_update);
      const dismissible = force ? false : rel?.dismissible !== false;
      const buttonLabel = (rel?.button_label || '').trim() || 'Update Now';
      const style = rel?.banner_style || 'amber';

      // 1. Admin Live Config release override
      if (cfgVer && isNewerSemver(cfgVer, APP_CURRENT_VERSION)) {
        if (active) {
          setUpdate({
            version: cfgVer,
            apkUrl:
              rel?.apk_url ||
              'https://github.com/arvind90782-hash/Sangrah-app/releases/latest',
            notes: rel?.release_notes || 'Performance & feature improvements.',
            force,
            dismissible,
            buttonLabel,
            style,
          });
        }
        return;
      }

      // If admin explicitly set a version <= current version, clear banner so it never re-shows after update!
      if (cfgVer && !isNewerSemver(cfgVer, APP_CURRENT_VERSION)) {
        try {
          if (localStorage.getItem(DISMISSED_VERSION_KEY)) {
            localStorage.removeItem(DISMISSED_VERSION_KEY);
          }
        } catch {
          // ignore
        }
      }

      // 2. Auto-check GitHub Releases latest tag only when current app is strictly older
      try {
        const res = await fetch(
          'https://api.github.com/repos/arvind90782-hash/Sangrah-app/releases/latest',
          { cache: 'no-store' }
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          tag_name?: string;
          html_url?: string;
          body?: string;
          assets?: Array<{ name?: string; browser_download_url?: string }>;
        };
        const latestTag = (data.tag_name || '').trim().replace(/^v/i, '');
        if (latestTag && isNewerSemver(latestTag, APP_CURRENT_VERSION) && active) {
          const apkAsset = (data.assets || []).find((a) =>
            (a.name || '').toLowerCase().endsWith('.apk')
          );
          setUpdate({
            version: latestTag,
            apkUrl:
              apkAsset?.browser_download_url ||
              data.html_url ||
              'https://github.com/arvind90782-hash/Sangrah-app/releases/latest',
            notes: (data.body || 'New version available with fixes and improvements.').slice(0, 180),
            force,
            dismissible,
            buttonLabel,
            style,
          });
        } else if (active) {
          setUpdate(null);
        }
      } catch {
        // Offline or rate-limited — stay silent
      }
    }

    void checkForUpdate();
    return () => {
      active = false;
    };
  }, [
    config.app_release?.latest_version,
    config.app_release?.apk_url,
    config.app_release?.release_notes,
    config.app_release?.force_update,
    config.app_release?.banner_enabled,
    config.app_release?.dismissible,
    config.app_release?.button_label,
    config.app_release?.banner_style,
    isNativeApp,
  ]);

  const handleDismissUpdate = () => {
    if (!update) return;
    setDismissedVersion(update.version);
    try {
      localStorage.setItem(DISMISSED_VERSION_KEY, update.version);
    } catch {
      // ignore
    }
  };

  const handleDismissNotice = (id: string) => {
    setDismissedNotices((prev) => {
      const next = Array.from(new Set([...prev, id]));
      try {
        localStorage.setItem(DISMISSED_NOTICES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const showUpdate =
    Boolean(update) &&
    config.app_release?.banner_enabled !== false &&
    (update!.force || dismissedVersion !== update!.version);

  const activeNotices = (config.notice_banners || []).filter(
    (b) => b && b.enabled && (b.title?.trim() || b.message?.trim()) && (!b.dismissible || !dismissedNotices.includes(b.id))
  );

  if (!showUpdate && activeNotices.length === 0) return null;

  const palette = update ? getUpdatePalette(update.style) : getUpdatePalette('amber');

  return (
    <div className="mx-3 mt-3 sm:mx-6 lg:mx-8 space-y-2.5">
      {showUpdate && update ? (
        <div
          role="status"
          className={`bento-card-soft px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-[1.5px] ${palette.wrap}`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <span
              className={`w-8 h-8 rounded-full border-[1.5px] border-[#1E1414] flex items-center justify-center shrink-0 ${palette.iconBg}`}
            >
              <Sparkles className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <p className={`text-xs font-bold ${palette.title}`}>
                New Update Available — v{update.version}
              </p>
              <p
                className={`text-[11px] font-medium line-clamp-2 ${
                  update.style === 'dark' ? 'text-white/80' : 'text-[#4A3634]'
                }`}
              >
                {update.notes}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href={update.apkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`bento-btn min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs ${palette.btn}`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>{update.buttonLabel}</span>
            </a>
            {update.dismissible && !update.force ? (
              <button
                type="button"
                onClick={handleDismissUpdate}
                aria-label="Dismiss update banner"
                className="w-8 h-8 rounded-full border-[1.5px] border-[#1E1414] bg-white inline-flex items-center justify-center text-[#1E1414]"
              >
                <X className="w-4 h-4" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {activeNotices.map((banner) => {
        const toneCls = getNoticeToneClasses(banner.tone);
        const isDark = banner.tone === 'dark';
        return (
          <div
            key={banner.id}
            role="status"
            className={`bento-card-soft px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-[1.5px] ${toneCls}`}
          >
            <div className="flex items-center gap-3 min-w-0 flex-1">
              {banner.image_url ? (
                <img
                  src={resolveApiUrl(banner.image_url)}
                  alt={banner.title || 'Notice'}
                  className="w-12 h-12 rounded-xl object-cover border border-black/15 shrink-0 bg-white"
                />
              ) : (
                <span className="w-9 h-9 rounded-xl bg-white/80 text-[#1E1414] border border-black/15 flex items-center justify-center shrink-0">
                  <Bell className="w-4 h-4" />
                </span>
              )}
              <div className="min-w-0">
                {banner.title ? (
                  <p className="text-xs font-extrabold leading-tight">{banner.title}</p>
                ) : null}
                {banner.message ? (
                  <p className={`text-[11px] font-medium mt-0.5 line-clamp-2 ${isDark ? 'text-white/80' : 'opacity-90'}`}>
                    {banner.message}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {banner.link_url ? (
                <a
                  href={banner.link_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`bento-pill min-h-[34px] inline-flex items-center gap-1.5 text-[11px] font-bold ${
                    isDark ? 'bg-white text-[#1E1919]' : 'bg-white text-[#1E1414]'
                  }`}
                >
                  <span>{banner.link_label?.trim() || 'Open'}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : null}
              {banner.dismissible ? (
                <button
                  type="button"
                  onClick={() => handleDismissNotice(banner.id)}
                  aria-label="Dismiss notice"
                  className="w-7 h-7 rounded-full border border-black/20 bg-white/90 inline-flex items-center justify-center text-[#1E1414]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
