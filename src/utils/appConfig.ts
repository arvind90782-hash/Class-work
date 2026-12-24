export interface CustomHomeSection {
  id: string;
  title: string;
  body: string;
  image_url?: string | null;
  button_label?: string | null;
  button_url?: string | null;
  bg_color?: string;
  enabled: boolean;
}

export interface NoticeBanner {
  id: string;
  enabled: boolean;
  title: string;
  message: string;
  image_url?: string | null;
  link_url?: string | null;
  link_label?: string | null;
  tone: 'maroon' | 'info' | 'success' | 'warning' | 'dark';
  dismissible: boolean;
}

export interface LiveAppConfig {
  version: number;
  updated_at: string;
  brand_name: string;
  brand_subtitle: string;
  hero_greeting_prefix: string;
  hero_tagline: string;
  hero_banner_url: string | null;
  logo_url: string | null;
  default_theme: 'classic' | 'lavender' | 'mint' | 'saffron';
  subject_covers: Record<string, string>;
  labels: {
    upload_button: string;
    notebooks_heading: string;
    scoreboard_heading: string;
    recent_uploads_heading: string;
    campus_banner_title: string;
    campus_banner_button: string;
  };
  visibility: {
    show_scoreboard: boolean;
    show_campus_banner: boolean;
    show_recent_pdfs: boolean;
    show_past_days: boolean;
    show_upload_button: boolean;
    show_feedback_nav: boolean;
  };
  custom_sections: CustomHomeSection[];
  notice_banners: NoticeBanner[];
  app_release: {
    latest_version: string;
    apk_url: string;
    release_notes: string;
    force_update: boolean;
    banner_enabled: boolean;
    dismissible: boolean;
    button_label: string;
    banner_style: 'amber' | 'maroon' | 'blue' | 'dark';
  };
}

export const DEFAULT_LIVE_APP_CONFIG: LiveAppConfig = {
  version: 1,
  updated_at: '2026-12-24T00:00:00.000Z',
  brand_name: 'संग्रह',
  brand_subtitle: 'KV New Cantt · Class 5E',
  hero_greeting_prefix: 'Namaste,',
  hero_tagline: 'क्लास का काम, संग्रह के नाम!',
  hero_banner_url: null,
  logo_url: null,
  default_theme: 'classic',
  subject_covers: {},
  labels: {
    upload_button: 'Upload',
    notebooks_heading: 'Class 5E Notebooks',
    scoreboard_heading: 'Class 5E Scoreboard',
    recent_uploads_heading: 'My Recent Uploads',
    campus_banner_title: "Snap & Share Today's Notebook Pages",
    campus_banner_button: 'Upload Notebook Pages',
  },
  visibility: {
    show_scoreboard: true,
    show_campus_banner: true,
    show_recent_pdfs: true,
    show_past_days: true,
    show_upload_button: true,
    show_feedback_nav: true,
  },
  custom_sections: [],
  notice_banners: [],
  app_release: {
    latest_version: '1.0.19',
    apk_url: 'https://github.com/arvind90782-hash/Sangrah-app/releases/latest',
    release_notes: '',
    force_update: false,
    banner_enabled: true,
    dismissible: true,
    button_label: 'Update Now',
    banner_style: 'amber',
  },
};

export function mergeLiveAppConfig(raw: Partial<LiveAppConfig> | null | undefined): LiveAppConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_LIVE_APP_CONFIG;
  return {
    ...DEFAULT_LIVE_APP_CONFIG,
    ...raw,
    subject_covers: {
      ...DEFAULT_LIVE_APP_CONFIG.subject_covers,
      ...(raw.subject_covers && typeof raw.subject_covers === 'object' ? raw.subject_covers : {}),
    },
    labels: {
      ...DEFAULT_LIVE_APP_CONFIG.labels,
      ...(raw.labels && typeof raw.labels === 'object' ? raw.labels : {}),
    },
    visibility: {
      ...DEFAULT_LIVE_APP_CONFIG.visibility,
      ...(raw.visibility && typeof raw.visibility === 'object' ? raw.visibility : {}),
    },
    custom_sections: Array.isArray(raw.custom_sections) ? raw.custom_sections : [],
    notice_banners: Array.isArray(raw.notice_banners) ? raw.notice_banners : [],
    app_release: {
      ...DEFAULT_LIVE_APP_CONFIG.app_release,
      ...(raw.app_release && typeof raw.app_release === 'object' ? raw.app_release : {}),
    },
  };
}

export function isNewerSemver(latest: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}
