import { createApiApp } from '../server/app';

let appInstance: any = null;

function getApp() {
  if (!appInstance) {
    appInstance = createApiApp();
  }
  return appInstance;
}

export default function handler(req: any, res: any) {
  if (req.url && !req.url.startsWith('/api')) {
    req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
  }

  return new Promise<void>((resolve, reject) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    res.on('error', reject);

    try {
      const app = getApp();
      app(req, res);
    } catch (err: any) {
      console.error('[Sangrah API Error in Vercel Function]:', err);
      if (!res.headersSent) {
        res.status(500).json({
          error: err?.message || 'Server error occurred in API function',
        });
      }
      resolve();
    }
  });
}
