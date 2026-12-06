import crypto from 'node:crypto';

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

let certCache: CertCache | null = null;

export interface VerifiedFirebaseToken {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export function getConfiguredFirebaseProjectId(): string | null {
  const id = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    'classwork-ec166'
  ).trim();
  return id || null;
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }

  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public verification certificates (HTTP ${res.status}).`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = match ? Number(match[1]) : 3600;

  certCache = {
    certs,
    expiresAt: now + Math.max(60, maxAgeSec) * 1000,
  };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const raw = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(raw) as T;
}

/**
 * Cryptographically verifies a Firebase Auth ID token using Google's official X.509 certificates.
 * Requires only the public FIREBASE_PROJECT_ID (no service-account private keys needed).
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId?: string
): Promise<VerifiedFirebaseToken> {
  const projectId = (expectedProjectId || getConfiguredFirebaseProjectId() || '').trim();
  if (!projectId) {
    throw new Error(
      'Firebase Project ID is not configured on the server (set FIREBASE_PROJECT_ID or VITE_FIREBASE_PROJECT_ID).'
    );
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Firebase token signing algorithm.');
  }

  const certs = await fetchGooglePublicCerts();
  const pemCert = certs[header.kid];
  if (!pemCert) {
    throw new Error('Firebase token signing key not recognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signatureBuf = Buffer.from(signatureB64, 'base64url');
  const validSig = verifier.verify(pemCert, signatureBuf);
  if (!validSig) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  }>(payloadB64);

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase token audience does not match this project.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase token issuer is invalid.');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Firebase token is missing user subject (uid).');
  }
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired. Please sign in again.');
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }

  return {
    uid: payload.sub,
    email: payload.email ? payload.email.trim().toLowerCase() : null,
    emailVerified: Boolean(payload.email_verified),
    name: payload.name ? payload.name.trim() : null,
  };
}
