# संग्रह (Sangrah) — Setup, Firebase Auth, Supabase & Vercel Deployment Guide

**संग्रह (Sangrah)** (*क्लास का काम, संग्रह के नाम!*) is an independently operated, student-made **Class 5E Digital Notebook & Daily Schoolwork Archive** for students of **Kendriya Vidyalaya New Cantt, Prayagraj (1st Shift)**. It is **not** an official KVS or school portal.

---

## 1. Environment Variables

Copy `.env.example` to `.env` (for local development) or add these keys in **AI Studio Secrets** / **Vercel Project Settings → Environment Variables**. Never commit real secrets to Git. Quote `.env` values containing `#` or spaces, for example `OWNER_INITIAL_PASSWORD="your-password#suffix"`.

### Supabase Database & Private Storage
| Variable | Scope | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Server | Supabase project URL (`https://<project-ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | Server | Supabase publishable/anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only (Secret) | Server-only service role key for private signed URLs & owner admin actions. **Never prefix with `VITE_`.** |
| `VITE_SUPABASE_URL` | Browser | Same Supabase URL |
| `VITE_SUPABASE_ANON_KEY` | Browser | Same Supabase publishable/anon key |

### Firebase Authentication (Google Sign-In & Email/Password)
| Variable | Scope | Purpose |
| --- | --- | --- |
| `FIREBASE_PROJECT_ID` | Server | Firebase Project ID used to verify Firebase ID tokens against Google's X.509 public certs |
| `VITE_FIREBASE_API_KEY` | Browser | Firebase Web SDK API key |
| `VITE_FIREBASE_AUTH_DOMAIN` | Browser | Firebase Auth domain (`<project-id>.firebaseapp.com`) |
| `VITE_FIREBASE_PROJECT_ID` | Browser | Firebase Project ID |
| `VITE_FIREBASE_STORAGE_BUCKET` | Browser | Firebase Storage bucket |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Browser | Firebase Messaging Sender ID |
| `VITE_FIREBASE_APP_ID` | Browser | Firebase Web App ID |
| `VITE_FIREBASE_MEASUREMENT_ID` | Browser | Optional Analytics Measurement ID |

### Sole Owner & Private Class 5E Access
| Variable | Scope | Purpose |
| --- | --- | --- |
| `OWNER_EMAIL` | Server | Sole student archive owner email (auto-linked on Firebase login or bootstrapped on startup) |
| `OWNER_INITIAL_PASSWORD` | Server only (Secret) | Initial password for sole owner account |
| `OWNER_DISPLAY_NAME` | Server | Sole owner display name |
| `CLASS_INVITE_CODE` | Server | Private Class 5E joining invite code (rotatable anytime in Admin Panel) |
| `SESSION_SECRET` | Server only (Secret) | Strong random hex string (64 chars) used to sign private HTTP-only sessions |
| `APP_URL` | Server | Public deployment URL |

> **Local Preview Fallback**: When Supabase environment variables are absent, local development uses persistent SQLite and local private storage. Vercel never falls back to temporary storage: it returns a clear configuration or schema error until Supabase is ready. This keeps local and live data from silently splitting. Set `OWNER_INITIAL_PASSWORD` to provision the configured owner; the application has no default owner password.

---

## 2. Supabase Database & Private Storage Migration

1. Open your Supabase Dashboard → **SQL Editor**.
2. On a new database, execute `supabase/migrations/0001_initial_schema.sql`, then `0002_student_contact.sql`, `0003_repair_student_id_foreign_key.sql`, and `0004_complete_feature_schema.sql`, in that order. For an already working installation that has run 0001–0003, run only 0004 when applying its schema upgrade. Migration 0004 fills in missing columns used by uploads, notebook review/history, reports, PDFs, profiles, and audit logs while preserving existing records.
   - Creates all **11 related tables** (`classes`, `students` with `firebase_uid`, `subjects`, `tasks`, `submissions`, `submission_pages`, `notebook_page_selections`, `page_version_history`, `reports`, `daily_pdf_archives`, `audit_logs`).
   - Seeds **Class 5E** and the **exact 6 subjects** (`English`, `EVS / TWAU — The World Around Us`, `Hindi`, `Mathematics`, `Computer`, `Music`).
   - Enables **Row Level Security (RLS)** on every table and creates two **private** Storage buckets (`notebook-pages` and `pdf-archives`).

---

## 3. Firebase Authentication Console Checklist

1. In Firebase Console → **Authentication → Sign-in method**, enable **Google** and **Email/Password**.
2. In **Authentication → Settings → Authorized domains**, add your Vercel production domain (and `localhost` for local testing).
3. All Firebase ID tokens are cryptographically verified on the Express backend before issuing an `HttpOnly` signed session cookie and checking Class 5E owner approval.

Student access requests require a valid email address or an international phone number (8–15 digits). Google registration uses the verified Google email by default and allows the student to provide a phone number instead.

---

## 4. Running Locally & Deploying to Vercel

```bash
npm install
npm run test
npm run dev
```

For Vercel deployment:
1. Connect your repository (`Framework Preset: Vite`, `Build Command: npm run build`, `Output Directory: dist`).
2. Add all environment variables from Section 1 in **Vercel Project Settings → Environment Variables**.
3. Keep `SUPABASE_SERVICE_ROLE_KEY`, `OWNER_INITIAL_PASSWORD`, and `SESSION_SECRET` strictly server-side (never prefixed with `VITE_`).
4. Deploy — `vercel.json` routes `/api/*` through `api/index.ts` and serves the SPA cleanly.
