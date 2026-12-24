import React, { useEffect, useState } from 'react';
import { Download, Sparkles, X } from 'lucide-react';
import { isNewerSemver, type LiveAppConfig } from '../../utils/appConfig';

export const APP_CURRENT_VERSION = '1.0.17';

interface AvailableUpdate {
  version: string;
  apkUrl: string;
  notes: string;
  force: boolean;
}

export function UpdateBanner({
  config,
  isNativeApp,
}: {
  config: LiveAppConfig;
  isNativeApp: boolean;
}) {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let active = true;

    async function checkForUpdate() {
      // 1. Check Admin Live Config release metadata first (instant override!)
      const cfgVer = (config.app_release?.latest_version || '').trim();
      if (cfgVer && isNewerSemver(cfgVer, APP_CURRENT_VERSION)) {
        if (active) {
          setUpdate({
            version: cfgVer.replace(/^v/i, ''),
            apkUrl:
              config.app_release?.apk_url ||
              'https://github.com/arvind90782-hash/Sangrah-app/releases/latest',
            notes: config.app_release?.release_notes || 'Performance & feature improvements.',
            force: Boolean(config.app_release?.force_update),
          });
        }
        return;
      }

      // 2. Also check GitHub Releases latest tag automatically for the Android app
      if (!isNativeApp) return;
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
        const latestTag = (data.tag_name || '').trim();
        if (latestTag && isNewerSemver(latestTag, APP_CURRENT_VERSION) && active) {
          const apkAsset = (data.assets || []).find((a) => (a.name || '').toLowerCase().endsWith('.apk'));
          setUpdate({
            version: latestTag.replace(/^v/i, ''),
            apkUrl: apkAsset?.browser_download_url || data.html_url || 'https://github.com/arvind90782-hash/Sangrah-app/releases/latest',
            notes: (data.body || 'New version available with fixes and improvements.').slice(0, 180),
            force: false,
          });
        }
      } catch {
        // Offline or rate-limited — stay silent
      }
    }

    void checkForUpdate();
    return () => {
      active = false;
    };
  }, [config.app_release?.latest_version, config.app_release?.apk_url, config.app_release?.release_notes, config.app_release?.force_update, isNativeApp]);

  if (!update || (dismissed && !update.force)) return null;

  return (
    <div
      role="status"
      className="mx-3 mt-3 sm:mx-6 lg:mx-8 bento-card-soft bg-[#FFE6C9] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <span className="w-8 h-8 rounded-full bg-[#FF9939] border-[1.5px] border-[#1E1414] flex items-center justify-center shrink-0">
          <Sparkles className="w-4 h-4 text-[#1E1414]" />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-bold text-[#1E1414]">
            New Update Available — v{update.version}
          </p>
          <p className="text-[11px] font-medium text-[#4A3634] line-clamp-2">
            {update.notes}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <a
          href={update.apkUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="bento-btn min-h-[36px] inline-flex items-center gap-1.5 bg-[#128807] text-white px-3.5 py-1.5 text-xs"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Update Now</span>
        </a>
        {!update.force ? (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss update banner"
            className="w-8 h-8 rounded-full border-[1.5px] border-[#1E1414] bg-white inline-flex items-center justify-center text-[#1E1414]"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
