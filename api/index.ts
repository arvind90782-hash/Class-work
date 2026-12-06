import { createApiApp } from '../server/app.ts';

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

  // If Vercel rewrote /api/(.*) to /api or /api/index, restore the original matched path
  const matchedPath = req.headers?.['x-matched-path'] || req.headers?.['x-forwarded-url'];
  if (
    matchedPath &&
    (req.url === '/api' ||
      req.url === '/api/' ||
      req.url === '/api/index' ||
      req.url?.startsWith('/api?') ||
      req.url?.startsWith('/api/index?'))
  ) {
    req.url = matchedPath;
  }

  // Support Vercel serverless environment where stream is pre-consumed or pre-parsed
  if (
    req.body !== undefined ||
    req.readableEnded ||
    req.complete ||
    req.readable === false
  ) {
    if (req.body === undefined || req.body === null) {
      req.body = {};
    } else if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (trimmed.length > 0) {
        try {
          req.body = JSON.parse(trimmed);
        } catch {
          // keep as is
        }
      } else {
        req.body = {};
      }
    } else if (Buffer.isBuffer(req.body)) {
      if (req.body.length > 0) {
        try {
          req.body = JSON.parse(req.body.toString('utf8'));
        } catch {
          // keep as is
        }
      } else {
        req.body = {};
      }
    }
    req._body = true;
  }

  return new Promise<void>((resolve, reject) => {
    let resolved = false;
    const safeResolve = () => {
      if (!resolved) {
        resolved = true;
        resolve();
      }
    };

    // 9-second timeout safeguard to prevent Vercel gateway FUNCTION_INVOCATION_FAILED
    const timeout = setTimeout(() => {
      if (!res.headersSent) {
        console.error('[Sangrah Vercel Timeout]: Request timed out on URL:', req.url);
        res.status(504).json({
          error: 'The Class 5E notebook server took too long to respond. Please try again.',
        });
      }
      safeResolve();
    }, 9000);

    res.on('finish', () => {
      clearTimeout(timeout);
      safeResolve();
    });
    res.on('close', () => {
      clearTimeout(timeout);
      safeResolve();
    });
    res.on('error', (err: any) => {
      clearTimeout(timeout);
      console.error('[Sangrah Vercel Response Error]:', err);
      safeResolve();
    });

    try {
      const app = getApp();
      app(req, res);
    } catch (err: any) {
      clearTimeout(timeout);
      console.error('[Sangrah API Error in Vercel Function]:', err);
      if (!res.headersSent) {
        res.status(500).json({
          error: err?.message || 'Server error occurred in API function',
        });
      }
      safeResolve();
    }
  });
}
