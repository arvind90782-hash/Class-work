# Sangrah — Class 5E Digital Notebook

Student-made archive for Class 5E schoolwork, notebook pages, submissions, and study PDFs. This is an independent project, not an official school or KVS portal.

## Run locally

Use Node.js 26.x, matching the Vercel project runtime.

```powershell
npm install
Copy-Item .env.example .env
npm run dev
```

Fill in the local `.env` values before signing in. Keep `.env` out of Git. See [SETUP.md](SETUP.md) for required Supabase migrations, Firebase sign-in setup, and Vercel configuration.

## Checks

```powershell
npm test
npm run build
```
