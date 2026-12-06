import { createApiApp } from '../server/app';

let appInstance: any = null;

function getApp() {
  if (!appInstance) {
    appInstance = createApiApp();
  }
  return appInstance;
}

export default async function handler(req: any, res: any) {
  try {
    // If Vercel stripped the /api prefix, prepend it so all /api/... Express routes match
    if (req.url && !req.url.startsWith('/api')) {
      req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
    }
    const app = getApp();
    return app(req, res);
  } catch (err: any) {
    console.error('[Sangrah API Error in Vercel Function]:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: err?.message || 'Server error occurred in API function',
      });
    }
  }
}
