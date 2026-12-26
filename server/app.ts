import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { StudentProfile, SubmissionLifecycleStatus } from '../src/types/classwork.ts';
import { getTodayIstDate, isValidAcademicDate } from '../src/utils/academicDate.ts';
import { normalizeRotation } from '../src/utils/notebookRules.ts';
import { computeNonDestructiveShift } from '../src/utils/pageNumberingEngine.ts';
import { findSimilarTasks } from '../src/utils/taskIntelligence.ts';
import { mergeLiveAppConfig } from '../src/utils/appConfig.ts';
import { ensureBackendServices, getBackendServices } from './db/index.ts';
import { validateUploadPageMetadata } from './db/submissionPageValidation.ts';
import type { PrivateStorageService } from './storage.ts';
import { verifyFirebaseIdToken } from './firebaseAuth.ts';
import { safeApiError } from './apiErrors.ts';
import { notifyAdminsOfActivity } from './adminAlerts.ts';
import {
  createSessionToken,
  parseCookieHeader,
  validateImageMagicBytes,
  validatePdfMagicBytes,
  verifySessionToken,
  verifySignedStorageSignature,
} from './security.ts';

const SESSION_COOKIE_NAME = 'classwork_session';

interface AuthenticatedRequest extends Request {
  authUser?: StudentProfile;
  authViaCookie?: boolean;
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB per file (images or PDF)
    files: 60,
  },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
    if (!allowed.has(file.mimetype)) {
      cb(new Error('Only JPEG, PNG, WebP images and PDF documents are supported.'));
      return;
    }
    cb(null, true);
  },
});

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      cb(new Error('Profile photo must be a JPG, PNG, or WebP image.'));
      return;
    }
    cb(null, true);
  },
});

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB PDF cap
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      cb(new Error('Only valid PDF files can be published.'));
      return;
    }
    cb(null, true);
  },
});

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') return true;
  return false;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isSecure = isHttpsRequest(req);

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${60 * 60 * 24 * 7}`,
  ];
  if (isSecure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(_req: Request, res: Response): void {
  const expired = 'Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; HttpOnly';
  res.setHeader('Set-Cookie', [
    `${SESSION_COOKIE_NAME}=; ${expired}; SameSite=Lax`,
    `${SESSION_COOKIE_NAME}=; ${expired}; Secure; SameSite=None`,
    `${SESSION_COOKIE_NAME}=; ${expired}; Secure; SameSite=None; Partitioned`,
  ]);
}

async function resolveAuthUser(req: AuthenticatedRequest): Promise<void> {
  const authHeader = req.headers.authorization;
  let token: string | undefined;
  let viaCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      viaCookie = true;
    }
  }

  const payload = verifySessionToken(token);
  if (!payload) return;

  const { repo } = getBackendServices();
  const user = await repo.getStudentById(payload.sub);
  if (!user) return;
  req.authUser = user;
  req.authViaCookie = viaCookie;
}

function verifyCsrfForCookieMutation(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (
    req.authViaCookie &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())
  ) {
    const customHeader = req.headers['x-requested-with'];
    if (customHeader !== 'Classwork-App') {
      res.status(403).json({ error: 'Missing required CSRF protection header.' });
      return;
    }
  }
  next();
}

function requireApproved(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.status !== 'approved') {
    res.status(403).json({
      error:
        req.authUser.status === 'pending'
          ? 'Your student account is awaiting approval from the Class 5 owner.'
          : 'Your student account has been suspended by the Class 5 owner.',
    });
    return;
  }
  next();
}

function requireOwner(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'owner' || req.authUser.status !== 'approved') {
    res.status(403).json({ error: 'Owner permissions are required for this action.' });
    return;
  }
  next();
}

function extFromMime(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'application/pdf') return 'pdf';
  return 'jpg';
}

function validateSubmissionFileBuffer(file: Express.Multer.File): string | null {
  const maxBytes = file.mimetype === 'application/pdf' ? 15 * 1024 * 1024 : 12 * 1024 * 1024;
  const actualFileSize = file.buffer?.byteLength;
  if (actualFileSize === undefined || !Number.isSafeInteger(actualFileSize) || actualFileSize <= 0 || actualFileSize > maxBytes) {
    return `File "${file.originalname}" has invalid file size.`;
  }
  if (file.mimetype === 'application/pdf') {
    if (!validatePdfMagicBytes(file.buffer)) {
      return `File "${file.originalname}" failed PDF integrity validation. Upload a genuine PDF document.`;
    }
    return null;
  }
  if (!validateImageMagicBytes(file.buffer, file.mimetype)) {
    return `File "${file.originalname}" failed image integrity validation. Upload genuine JPEG, PNG, or WebP photos.`;
  }
  return null;
}

export function createApiApp(): express.Express {
  const app = express();
  // Support Capacitor Android WebView & configured origins with credentials
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  // Support Vercel serverless environment where stream is pre-consumed or pre-parsed
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (
      req.body !== undefined ||
      req.readableEnded ||
      (req as any).complete ||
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
            // not JSON, keep as is
          }
        } else {
          req.body = {};
        }
      } else if (Buffer.isBuffer(req.body)) {
        if (req.body.length > 0) {
          try {
            req.body = JSON.parse(req.body.toString('utf8'));
          } catch {
            // not JSON, keep as is
          }
        } else {
          req.body = {};
        }
      }
      (req as any)._body = true;
    }
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  // Server health / heartbeat endpoint
  app.get(['/api', '/api/health', '/api/ping'], (_req: Request, res: Response) => {
    res.json({ ok: true, app: 'संग्रह (Sangrah) Class 5E Archive', status: 'online' });
  });

  // Ensure backend services are schema-checked and owner-synced, then attach auth user
  app.use('/api', async (req: AuthenticatedRequest, _res, next) => {
    try {
      await ensureBackendServices();
      await resolveAuthUser(req);
      next();
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', verifyCsrfForCookieMutation);

  // --------------------------------------------------------------------------
  // Auth & Session Routes
  // --------------------------------------------------------------------------
  const withSignedAvatar = async (storage: PrivateStorageService, student: StudentProfile): Promise<StudentProfile> => {
    if (!student.profile_photo_path) return student;
    const url = await storage.getSignedUrl('student-avatars', student.profile_photo_path, 3600).catch(() => null);
    return { ...student, profile_photo_url: url };
  };

  app.get('/api/auth/session', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo, storage } = getBackendServices();
      const [cls, infrastructure] = await Promise.all([
        repo.getClassRecord(),
        repo.getInfrastructureStatus(),
      ]);
      const user = req.authUser ? await withSignedAvatar(storage, req.authUser) : null;
      const isOwner = user?.role === 'owner' && user.status === 'approved';

      res.json({
        authenticated: Boolean(user),
        user,
        classInfo: {
          id: cls.id,
          name: cls.name || 'Class 5E',
          description: cls.description,
          academic_year: cls.academic_year || '2026-27',
          timezone: cls.timezone || 'Asia/Kolkata',
          ...(isOwner ? { invite_code: cls.invite_code } : {}),
        },
        infrastructure,
      });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Session lookup failed') });
    }
  });

  const bootstrapOwnerSchema = z.object({
    displayName: z.string().trim().min(2, 'Enter owner name (2+ characters)').max(80),
    email: z.string().trim().email('Enter a valid owner email'),
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    inviteCode: z.string().trim().min(4, 'Invite code must be at least 4 characters').max(40),
  });

  app.post('/api/auth/bootstrap-owner', async (req: Request, res: Response) => {
    try {
      const parsed = bootstrapOwnerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
        return;
      }
      const { repo } = getBackendServices();
      if (await repo.hasOwnerAccount()) {
        res.status(409).json({ error: 'The sole owner account has already been set up.' });
        return;
      }

      const owner = await repo.bootstrapOwner(parsed.data);
      const token = createSessionToken(owner.id, owner.role, owner.class_id);
      setSessionCookie(req, res, token);
      res.status(201).json({ user: owner, token });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Owner setup failed') });
    }
  });

  const studentContactSchema = z
    .string()
    .trim()
    .min(1, 'Enter an email address or phone number')
    .max(254, 'Contact details are too long')
    .transform((value) =>
      value.includes('@') ? value.toLowerCase() : value.replace(/[()\s-]/g, '')
    )
    .refine(
      (value) =>
        z.string().email().safeParse(value).success || /^\+?[1-9]\d{7,14}$/.test(value),
      'Enter a valid email address or phone number with 8 to 15 digits'
    );

  const registerStudentSchema = z.object({
    inviteCode: z.string().trim().min(3, 'Enter the private class invite code').max(40),
    displayName: z.string().trim().min(2, 'Enter your full name').max(80),
    rollNumber: z
      .string()
      .trim()
      .min(1, 'Enter your Class 5 roll number')
      .max(24)
      .regex(/^[A-Za-z0-9\- ]+$/, 'Roll number may only contain letters, numbers, and hyphens'),
    contact: studentContactSchema,
    password: z.string().min(6, 'Choose a password of at least 6 characters').max(128),
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try {
      const parsed = registerStudentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data' });
        return;
      }
      const { repo } = getBackendServices();
      if (!(await repo.hasOwnerAccount())) {
        res.status(400).json({
          error: 'The Class 5 archive owner must complete initial setup before students can join.',
        });
        return;
      }

      const student = await repo.registerStudent(parsed.data);
      await notifyAdminsOfActivity({
        event: 'New Student Join Request',
        actor: `${student.display_name} (Roll ${student.roll_number})`,
        summary: 'A new student requested access to Class 5E Sangrah.',
        details: { Roll: student.roll_number, Contact: student.contact || 'N/A', Status: student.status },
      });
      const token = createSessionToken(student.id, student.role, student.class_id);
      setSessionCookie(req, res, token);
      res.status(201).json({ user: student, token });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Registration failed') });
    }
  });

  const loginSchema = z.object({
    identifier: z.string().trim().min(1, 'Enter your roll number or owner email').max(120),
    password: z.string().min(1, 'Enter your password').max(128),
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials' });
        return;
      }
      const { repo, storage } = getBackendServices();
      const rawUser = await repo.authenticateUser(parsed.data.identifier, parsed.data.password);
      if (!rawUser) {
        res.status(401).json({ error: 'Invalid roll number / email or password.' });
        return;
      }
      const user = await withSignedAvatar(storage, rawUser);

      if (user.role !== 'owner') {
        await notifyAdminsOfActivity({
          event: 'Student Signed In',
          actor: `${user.display_name} (Roll ${user.roll_number})`,
          summary: 'Signed in to Sangrah Class 5E.',
          details: { Roll: user.roll_number, Status: user.status },
        });
      }

      const token = createSessionToken(user.id, user.role, user.class_id);
      setSessionCookie(req, res, token);
      res.json({ user, token });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Login failed') });
    }
  });

  app.patch('/api/profile', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        display_name: z.string().trim().min(2).max(80).optional(),
        contact: studentContactSchema.nullable().optional(),
      });
      const rawBody = {
        ...req.body,
        contact: typeof req.body?.contact === 'string' && req.body.contact.trim() === '' ? null : req.body?.contact,
      };
      const parsed = schema.safeParse(rawBody);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile details' });
        return;
      }
      const { repo } = getBackendServices();
      const profile = await repo.updateOwnStudentProfile(req.authUser!.id, parsed.data);
      res.json({ profile });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update profile') });
    }
  });

  app.get('/api/profile', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo, storage } = getBackendServices();
      const profile = await repo.getStudentById(req.authUser!.id);
      if (!profile) {
        res.status(404).json({ error: 'Student profile not found.' });
        return;
      }
      const profilePhotoUrl = profile.profile_photo_path
        ? await storage.getSignedUrl('student-avatars', profile.profile_photo_path, 3600).catch(() => null)
        : null;
      res.json({ profile: { ...profile, profile_photo_url: profilePhotoUrl } });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load profile') });
    }
  });

  app.post(
    '/api/profile/photo',
    requireApproved,
    avatarUpload.single('photo'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const file = req.file;
        if (!file || !validateImageMagicBytes(file.buffer, file.mimetype)) {
          res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP profile photo (maximum 3 MB).' });
          return;
        }
        const { repo, storage } = getBackendServices();
        const current = await repo.getStudentById(req.authUser!.id);
        if (!current) {
          res.status(404).json({ error: 'Student profile not found.' });
          return;
        }
        const extension = file.mimetype === 'image/jpeg' ? 'jpg' : file.mimetype === 'image/png' ? 'png' : 'webp';
        const storagePath = `${req.authUser!.id}/${crypto.randomUUID()}.${extension}`;
        await storage.uploadObject('student-avatars', storagePath, file.buffer, file.mimetype);
        let profile: StudentProfile;
        try {
          profile = await repo.updateOwnStudentProfile(req.authUser!.id, { profile_photo_path: storagePath });
        } catch (error) {
          await storage.deleteObject('student-avatars', storagePath).catch(() => undefined);
          throw error;
        }
        if (current.profile_photo_path) {
          await storage.deleteObject('student-avatars', current.profile_photo_path).catch(() => undefined);
        }
        const profilePhotoUrl = await storage.getSignedUrl('student-avatars', storagePath, 3600);
        res.json({ profile: { ...profile, profile_photo_url: profilePhotoUrl } });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to update profile photo') });
      }
    }
  );

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/change-password', async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.authUser) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const schema = z.object({
        currentPassword: z.string().min(1, 'Enter your current password').max(128),
        newPassword: z.string().min(6, 'New password must be at least 6 characters').max(128),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input' });
        return;
      }
      if (req.authUser.role === 'owner' && parsed.data.newPassword.length < 8) {
        res.status(400).json({ error: 'Owner password must be at least 8 characters long.' });
        return;
      }
      const { repo } = getBackendServices();
      await repo.changePassword(req.authUser.id, parsed.data.currentPassword, parsed.data.newPassword);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Unable to change password') });
    }
  });

  app.post('/api/auth/firebase-login', async (req: Request, res: Response) => {
    try {
      const schema = z.object({ idToken: z.string().min(20, 'Missing Firebase ID token') });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Firebase token payload' });
        return;
      }

      const verified = await verifyFirebaseIdToken(parsed.data.idToken);
      const { repo } = getBackendServices();
      const user = await repo.findOrLinkFirebaseUser({
        firebaseUid: verified.uid,
        email: verified.email,
        name: verified.name,
      });

      if (!user) {
        await notifyAdminsOfActivity({
          event: 'First-Time Google Sign-In Started',
          actor: verified.name || verified.email || 'New Google User',
          summary: 'A new user signed in with Google for the first time and is completing Class 5E registration.',
          details: { Email: verified.email || 'N/A' },
        });
        res.json({
          needsClassJoin: true,
          firebaseUser: {
            email: verified.email,
            name: verified.name,
          },
        });
        return;
      }

      if (user.role !== 'owner') {
        await notifyAdminsOfActivity({
          event: 'Student Signed In with Google',
          actor: `${user.display_name} (Roll ${user.roll_number})`,
          summary: 'Signed in using Google account.',
          details: { Email: verified.email || 'N/A', Roll: user.roll_number, Status: user.status },
        });
      }

      const token = createSessionToken(user.id, user.role, user.class_id);
      setSessionCookie(req, res, token);
      res.json({ needsClassJoin: false, user, token });
    } catch (err) {
      res.status(401).json({ error: safeApiError(err, 'Firebase authentication failed') });
    }
  });

  app.post('/api/auth/firebase-join', async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        idToken: z.string().min(20, 'Missing Firebase ID token'),
        inviteCode: z.string().trim().min(3, 'Enter the private Class 5E invite code').max(40),
        displayName: z.string().trim().min(2, 'Enter your full name').max(80),
        contact: studentContactSchema,
        rollNumber: z
          .string()
          .trim()
          .min(1, 'Enter your Class 5E roll number')
          .max(24)
          .regex(/^[A-Za-z0-9\- ]+$/, 'Roll number may only contain letters, numbers, and hyphens'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data' });
        return;
      }

      const verified = await verifyFirebaseIdToken(parsed.data.idToken);
      const { repo } = getBackendServices();
      if (!(await repo.hasOwnerAccount())) {
        res.status(400).json({
          error: 'The Class 5E archive owner must complete initial setup before students can join.',
        });
        return;
      }

      const student = await repo.registerFirebaseStudent({
        firebaseUid: verified.uid,
        email: verified.email,
        contact: parsed.data.contact,
        inviteCode: parsed.data.inviteCode,
        displayName: parsed.data.displayName,
        rollNumber: parsed.data.rollNumber,
      });
      await notifyAdminsOfActivity({
        event: 'New Student Joined via Google',
        actor: `${student.display_name} (Roll ${student.roll_number})`,
        summary: 'A first-time user completed Google Sign-In registration for Class 5E.',
        details: {
          Roll: student.roll_number,
          Email: verified.email || 'N/A',
          Contact: parsed.data.contact,
          Status: student.status,
        },
      });
      const token = createSessionToken(student.id, student.role, student.class_id);
      setSessionCookie(req, res, token);
      res.status(201).json({ user: student, token });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Firebase Class 5E join failed') });
    }
  });

  // --------------------------------------------------------------------------
  // Private Signed Storage Delivery (Local Mode)
  // --------------------------------------------------------------------------
  app.get('/api/storage/file', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const bucket = String(req.query.bucket || '');
      const storagePath = String(req.query.path || '');
      const exp = String(req.query.exp || '');
      const sig = String(req.query.sig || '');

      if (bucket !== 'notebook-pages' && bucket !== 'pdf-archives' && bucket !== 'student-avatars') {
        res.status(400).json({ error: 'Invalid bucket' });
        return;
      }

      if (!verifySignedStorageSignature(bucket, storagePath, exp, sig)) {
        res.status(403).json({ error: 'Signed storage URL is invalid or expired.' });
        return;
      }

      // Enforce private access: require authenticated approved member on cookie/bearer too when available
      // Note: <img> tags send HttpOnly cookie automatically; HMAC signature with 1h expiry also prevents public guessing.
      const { storage } = getBackendServices();
      const fileBuffer = await storage.readLocalObject(bucket, storagePath);
      if (!fileBuffer) {
        res.status(404).json({ error: 'Private file not found' });
        return;
      }

      let contentType = 'application/octet-stream';
      if (storagePath.endsWith('.pdf')) contentType = 'application/pdf';
      else if (storagePath.endsWith('.png')) contentType = 'image/png';
      else if (storagePath.endsWith('.webp')) contentType = 'image/webp';
      else if (storagePath.endsWith('.jpg') || storagePath.endsWith('.jpeg')) contentType = 'image/jpeg';

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.query.download === '1') {
        const filename = storagePath.split('/').pop() || 'classwork-file';
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      }
      res.send(fileBuffer);
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Unable to read private file') });
    }
  });

  // --------------------------------------------------------------------------
  // Dashboard & Subjects
  // --------------------------------------------------------------------------
  app.get('/api/dashboard', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const requestedDate = typeof req.query.date === 'string' ? req.query.date : getTodayIstDate();
      const selectedDate = isValidAcademicDate(requestedDate) ? requestedDate : getTodayIstDate();
      const summary = await repo.getDashboardSummary(
        selectedDate,
        req.authUser!.role === 'owner',
        req.authUser!.id
      );
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load dashboard') });
    }
  });

  app.get('/api/subjects', requireApproved, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const subjects = await repo.listSubjects();
      res.json({ subjects });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load subjects') });
    }
  });

  // --------------------------------------------------------------------------
  // Tasks
  // --------------------------------------------------------------------------
  app.get('/api/tasks', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const tasks = await repo.listTasks(
        {
          subjectId: typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined,
          academicDate: typeof req.query.academicDate === 'string' ? req.query.academicDate : undefined,
          dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
          dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          status: typeof req.query.status === 'string' ? (req.query.status as never) : undefined,
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          contributorId:
            typeof req.query.contributorId === 'string' ? req.query.contributorId : undefined,
          includeMerged: req.query.includeMerged === '1',
        },
        req.authUser!.role === 'owner'
      );
      res.json({ tasks });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to list tasks') });
    }
  });

  app.get('/api/tasks/similar', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId.trim() : '';
      const academicDate = typeof req.query.academicDate === 'string' ? req.query.academicDate.trim() : '';
      const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
      const chapter = typeof req.query.chapter === 'string' ? req.query.chapter.trim() : undefined;
      const exercise = typeof req.query.exercise === 'string' ? req.query.exercise.trim() : undefined;

      if (!subjectId || !isValidAcademicDate(academicDate) || title.length < 2) {
        res.json({ suggestions: [] });
        return;
      }

      const { repo } = getBackendServices();
      const tasks = await repo.listTasks({ subjectId }, req.authUser!.role === 'owner');
      const suggestions = findSimilarTasks({ subjectId, academicDate, title, chapter, exercise }, tasks);
      res.json({ suggestions });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to check similar tasks') });
    }
  });

  app.get('/api/tasks/:id', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const task = await repo.getTaskDetail(String(req.params.id), req.authUser!.role === 'owner');
      if (!task) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }
      res.json({ task });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load task') });
    }
  });

  const createTaskSchema = z.object({
    subjectId: z.string().min(1),
    academicDate: z.string().refine(isValidAcademicDate, 'Enter a valid academic date (YYYY-MM-DD)'),
    title: z.string().trim().min(2, 'Enter a clear task title').max(180),
    chapter: z.string().trim().max(120).optional().nullable(),
    exercise: z.string().trim().max(120).optional().nullable(),
    pageNumbers: z.string().trim().max(80).optional().nullable(),
    questionNumbers: z.string().trim().max(120).optional().nullable(),
    instructions: z.string().trim().max(600).optional().nullable(),
    expectedPageCount: z.number().int().min(1).max(50).optional(),
  });

  app.post('/api/tasks', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = createTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid task data' });
        return;
      }
      const { repo } = getBackendServices();
      const cls = await repo.getClassRecord();
      const task = await repo.createTask({
        classId: cls.id,
        subjectId: parsed.data.subjectId,
        academicDate: parsed.data.academicDate,
        title: parsed.data.title,
        chapter: parsed.data.chapter,
        exercise: parsed.data.exercise,
        pageNumbers: parsed.data.pageNumbers,
        questionNumbers: parsed.data.questionNumbers,
        instructions: parsed.data.instructions,
        expectedPageCount: parsed.data.expectedPageCount ?? 1,
        createdBy: req.authUser!.id,
      });
      res.status(201).json({ task });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to create task') });
    }
  });

  const updateTaskSchema = z.object({
    academic_date: z.string().refine(isValidAcademicDate, 'Invalid date').optional(),
    title: z.string().trim().min(2).max(180).optional(),
    subject_id: z.string().min(1).optional(),
    chapter: z.string().trim().max(120).nullable().optional(),
    exercise: z.string().trim().max(120).nullable().optional(),
    page_numbers: z.string().trim().max(80).nullable().optional(),
    question_numbers: z.string().trim().max(120).nullable().optional(),
    instructions: z.string().trim().max(600).nullable().optional(),
    date_change_reason: z.string().trim().max(300).optional(),
  });

  app.patch('/api/tasks/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = updateTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid task update' });
        return;
      }
      const { repo } = getBackendServices();
      const task = await repo.updateTaskByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json({ task });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update task') });
    }
  });

  app.delete('/api/tasks/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
      const { repo } = getBackendServices();
      await repo.permanentlyDeleteTaskByOwner(req.authUser!.id, String(req.params.id), reason);
      res.status(204).end();
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to permanently delete task') });
    }
  });

  app.post('/api/tasks/permanent-delete', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    const schema = z.object({
      taskIds: z.array(z.string().uuid()).min(1).max(100),
      reason: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select between 1 and 100 valid tasks to permanently delete.' });
      return;
    }
    try {
      const { repo } = getBackendServices();
      const deletedCount = await repo.permanentlyDeleteTasksByOwner(
        req.authUser!.id,
        parsed.data.taskIds,
        parsed.data.reason
      );
      res.json({ deletedCount });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to permanently delete tasks') });
    }
  });

  app.post('/api/tasks/merge', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        sourceTaskId: z.string().min(1),
        targetTaskId: z.string().min(1),
        reason: z.string().trim().max(300).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select both source and target tasks to merge.' });
        return;
      }
      const { repo } = getBackendServices();
      const merged = await repo.mergeTasksByOwner(
        req.authUser!.id,
        parsed.data.sourceTaskId,
        parsed.data.targetTaskId,
        parsed.data.reason
      );
      res.json({ task: merged });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to merge tasks') });
    }
  });

  app.post('/api/tasks/:id/finalise', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const finalised = Boolean(req.body?.finalised);
      const { repo } = getBackendServices();
      const task = await repo.finaliseTaskByOwner(req.authUser!.id, String(req.params.id), finalised);
      res.json({ task });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update finalisation status') });
    }
  });

  // --------------------------------------------------------------------------
  // Submissions & Private Image Upload
  // --------------------------------------------------------------------------
  app.get('/api/submissions', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const isOwner = req.authUser!.role === 'owner';
      const mineOnly = req.query.mine === '1';
      const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
      const submissions = await repo.listSubmissions(
        {
          subjectId: typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined,
          academicDate: typeof req.query.academicDate === 'string' ? req.query.academicDate : undefined,
          dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
          dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          status: statusParam as SubmissionLifecycleStatus | undefined,
          contributorId: mineOnly
            ? req.authUser!.id
            : typeof req.query.contributorId === 'string'
              ? req.query.contributorId
              : undefined,
          includeHidden: isOwner && req.query.includeHidden !== '0',
        },
        isOwner
      );
      res.json({ submissions });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to list submissions') });
    }
  });

  app.post('/api/submissions/prepare-upload', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo, storage } = getBackendServices();
      if (!storage.createSignedUploadUrls) {
        res.json({ directUpload: false });
        return;
      }

      const fileMetaSchema = z.object({
        originalFilename: z.string().trim().min(1).max(160),
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
        fileSizeBytes: z.number().int().positive().max(15 * 1024 * 1024),
        width: z.number().int().positive().max(12000),
        height: z.number().int().positive().max(12000),
        rotation: z.number().int().optional(),
        displayPosition: z.number().int().min(1).optional(),
        notebookPageNumber: z.number().int().min(1).max(9999).nullable().optional(),
      });

      const prepareSchema = z.object({
        submissionId: z.string().trim().optional(),
        taskId: z.string().trim().optional(),
        subjectId: z.string().trim().optional(),
        chapterId: z.string().trim().nullable().optional(),
        academicDate: z.string().trim(),
        title: z.string().trim().optional(),
        chapter: z.string().trim().nullable().optional(),
        exercise: z.string().trim().nullable().optional(),
        pageNumbers: z.string().trim().nullable().optional(),
        questionNumbers: z.string().trim().nullable().optional(),
        instructions: z.string().trim().nullable().optional(),
        files: z.array(fileMetaSchema).min(1).max(60),
      });

      const parsed = prepareSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid upload prepare payload.' });
        return;
      }

      const body = parsed.data;
      if (!isValidAcademicDate(body.academicDate)) {
        res.status(400).json({ error: 'Provide a valid academic work date (YYYY-MM-DD).' });
        return;
      }

      let taskId = body.taskId || '';
      if (!taskId) {
        const effectiveTitle = body.title?.trim() || body.chapter?.trim() || '';
        if (!body.subjectId || effectiveTitle.length < 2) {
          res.status(400).json({ error: 'Select an existing chapter/work item or provide a subject and title.' });
          return;
        }
        const cls = await repo.getClassRecord();
        const createdTask = await repo.createTask({
          classId: cls.id,
          subjectId: body.subjectId,
          chapterId: body.chapterId ?? null,
          academicDate: body.academicDate,
          title: effectiveTitle,
          chapter: body.chapter ?? effectiveTitle,
          exercise: body.exercise ?? null,
          pageNumbers: body.pageNumbers ?? null,
          questionNumbers: body.questionNumbers ?? null,
          instructions: body.instructions ?? null,
          expectedPageCount: body.files.length,
          createdBy: req.authUser!.id,
        });
        taskId = createdTask.id;
      }

      const batchId = crypto.randomUUID();
      const targets = body.files.map((f, idx) => {
        const ext = extFromMime(f.mimeType);
        return {
          index: idx,
          storagePath: `class5/${body.academicDate}/${taskId}/${batchId}_p${idx + 1}.${ext}`,
        };
      });

      const urlMap = await storage.createSignedUploadUrls(
        'notebook-pages',
        targets.map((t) => t.storagePath)
      );

      res.json({
        directUpload: true,
        taskId,
        targets: targets.map((t) => ({
          index: t.index,
          storagePath: t.storagePath,
          signedUrl: urlMap[t.storagePath],
        })),
      });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Could not prepare direct upload.') });
    }
  });

  app.post('/api/submissions/finalize-upload', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const pageInputSchema = z.object({
        pageNumber: z.number().int().min(1),
        displayPosition: z.number().int().min(1).optional(),
        notebookPageNumber: z.number().int().min(1).max(9999).nullable().optional(),
        storagePath: z.string().trim().min(5).max(300),
        originalFilename: z.string().trim().min(1).max(160),
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
        fileSizeBytes: z.number().int().positive().max(15 * 1024 * 1024),
        fileHash: z.string().trim().regex(/^[a-fA-F0-9]{64}$/).nullable().optional(),
        width: z.number().int().positive().max(12000),
        height: z.number().int().positive().max(12000),
        rotation: z.number().int().optional(),
      });

      const finalizeSchema = z.object({
        submissionId: z.string().trim().optional(),
        taskId: z.string().trim().min(1),
        chapterId: z.string().trim().nullable().optional(),
        academicDate: z.string().trim(),
        notes: z.string().max(500).nullable().optional(),
        confirmationChecked: z.literal(true),
        status: z.enum(['draft', 'submitted']).default('submitted'),
        pages: z.array(pageInputSchema).min(1).max(60),
      });

      const parsed = finalizeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid finalize payload.' });
        return;
      }

      const body = parsed.data;
      if (!isValidAcademicDate(body.academicDate)) {
        res.status(400).json({ error: 'Provide a valid academic work date (YYYY-MM-DD).' });
        return;
      }

      for (const p of body.pages) {
        if (!p.storagePath.startsWith('class5/') || p.storagePath.includes('..')) {
          res.status(400).json({ error: 'Invalid uploaded storage path.' });
          return;
        }
      }

      const { repo } = getBackendServices();
      const uploadedPages = body.pages.map((p, idx) => ({
        pageNumber: p.pageNumber ?? idx + 1,
        displayPosition: p.displayPosition ?? idx + 1,
        notebookPageNumber: p.notebookPageNumber ?? null,
        storageBucket: 'notebook-pages' as const,
        storagePath: p.storagePath,
        originalFilename: p.originalFilename.slice(0, 140),
        mimeType: p.mimeType,
        fileSizeBytes: p.fileSizeBytes,
        fileHash: p.fileHash ?? null,
        width: p.width,
        height: p.height,
        rotation: normalizeRotation(p.rotation ?? 0),
      }));

      if (body.submissionId) {
        const submission = await repo.appendSubmissionPages(
          req.authUser!.id,
          req.authUser!.role === 'owner' ? 'owner' : 'student',
          body.submissionId,
          uploadedPages
        );
        await notifyAdminsOfActivity({
          event: 'More Pages Added to Submission',
          actor: `${req.authUser!.display_name} (Roll ${req.authUser!.roll_number})`,
          summary: `Added ${uploadedPages.length} ${uploadedPages.length === 1 ? 'page' : 'pages'} via fast direct upload.`,
          details: { SubmissionId: body.submissionId, AddedPages: uploadedPages.length },
        });
        res.status(200).json({ submission, taskId: body.taskId });
        return;
      }

      const submission = await repo.createSubmission({
        taskId: body.taskId,
        chapterId: body.chapterId ?? null,
        contributorId: req.authUser!.id,
        academicDate: body.academicDate,
        notes: body.notes?.trim() || null,
        confirmationChecked: true,
        status: body.status,
        pages: uploadedPages,
      });

      await notifyAdminsOfActivity({
        event: 'New Notebook Work Uploaded',
        actor: `${req.authUser!.display_name} (Roll ${req.authUser!.roll_number})`,
        summary: `Uploaded ${uploadedPages.length} ${uploadedPages.length === 1 ? 'page' : 'pages'} for ${body.academicDate}.`,
        details: { Date: body.academicDate, Pages: uploadedPages.length, Status: body.status },
      });

      res.status(201).json({ submission, taskId: body.taskId });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to save uploaded pages.') });
    }
  });

  app.post(
    '/api/submissions',
    requireApproved,
    imageUpload.array('files', 60),
    async (req: AuthenticatedRequest, res: Response) => {
      let storageForCleanup: PrivateStorageService | null = null;
      const uploadedStoragePaths: string[] = [];
      try {
        const files = (req.files as Express.Multer.File[]) || [];
        if (files.length === 0) {
          res.status(400).json({ error: 'Attach at least one notebook page photo before submitting.' });
          return;
        }

        const confirmationChecked = req.body.confirmationChecked === 'true';
        if (!confirmationChecked) {
          res.status(400).json({
            error: 'You must tick the mandatory accuracy confirmation checkbox before submitting.',
          });
          return;
        }

        const academicDate = String(req.body.academicDate || '');
        if (!isValidAcademicDate(academicDate)) {
          res.status(400).json({ error: 'Provide a valid academic work date (YYYY-MM-DD).' });
          return;
        }

        let rawPageMeta: unknown;
        try {
          rawPageMeta = JSON.parse(String(req.body.pageMeta || 'null'));
        } catch {
          res.status(400).json({ error: 'Page metadata is invalid JSON. Please reselect the photos and try again.' });
          return;
        }
        let pageMeta: ReturnType<typeof validateUploadPageMetadata>;
        try {
          pageMeta = validateUploadPageMetadata(rawPageMeta, files.length);
        } catch {
          res.status(400).json({ error: 'Each photo must include valid width, height, and rotation metadata.' });
          return;
        }

        // Validate real file magic bytes before saving anything
        for (const f of files) {
          const validationError = validateSubmissionFileBuffer(f);
          if (validationError) {
            res.status(400).json({ error: validationError });
            return;
          }
        }

        const { repo, storage } = getBackendServices();
        storageForCleanup = storage;
        const cls = await repo.getClassRecord();
        let taskId = typeof req.body.taskId === 'string' ? req.body.taskId.trim() : '';

        if (!taskId) {
          const subjectId = String(req.body.subjectId || '').trim();
          const title = String(req.body.title || '').trim();
          if (!subjectId || title.length < 2) {
            res.status(400).json({
              error: 'Select an existing task or provide a subject and clear task title.',
            });
            return;
          }
          const createdTask = await repo.createTask({
            classId: cls.id,
            subjectId,
            academicDate,
            title,
            chapter: req.body.chapter ? String(req.body.chapter) : null,
            exercise: req.body.exercise ? String(req.body.exercise) : null,
            pageNumbers: req.body.pageNumbers ? String(req.body.pageNumbers) : null,
            questionNumbers: req.body.questionNumbers ? String(req.body.questionNumbers) : null,
            instructions: req.body.instructions ? String(req.body.instructions) : null,
            expectedPageCount: files.length,
            createdBy: req.authUser!.id,
          });
          taskId = createdTask.id;
        }

        const batchId = crypto.randomUUID();
        const uploadedPages = files.map((f, idx) => {
          const ext = extFromMime(f.mimetype);
          const storagePath = `class5/${academicDate}/${taskId}/${batchId}_p${idx + 1}.${ext}`;
          const meta = pageMeta[idx];
          return {
            pageNumber: idx + 1,
            displayPosition: meta.displayPosition ?? idx + 1,
            notebookPageNumber: meta.notebookPageNumber ?? null,
            storageBucket: 'notebook-pages' as const,
            storagePath,
            originalFilename: f.originalname.slice(0, 140),
            mimeType: f.mimetype,
            fileSizeBytes: f.buffer.byteLength,
            width: meta.width,
            height: meta.height,
            rotation: normalizeRotation(meta.rotation),
          };
        });
        for (let start = 0; start < files.length; start += 8) {
          const batch = files.slice(start, start + 8);
          const results = await Promise.allSettled(batch.map(async (file, offset) => {
            const page = uploadedPages[start + offset];
            await storage.uploadObject(page.storageBucket, page.storagePath, file.buffer, file.mimetype);
            return page.storagePath;
          }));
          for (const result of results) {
            if (result.status === 'fulfilled') uploadedStoragePaths.push(result.value);
          }
          const failedUpload = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
          if (failedUpload) throw failedUpload.reason;
        }

        const requestedStatus = req.body.status === 'draft' ? 'draft' : 'submitted';
        const incomingNumbers = uploadedPages
          .map((p) => p.notebookPageNumber)
          .filter((n): n is number => typeof n === 'number' && n >= 1);

        if (requestedStatus === 'submitted' && incomingNumbers.length > 0) {
          try {
            const fastRepo = repo as {
              getTaskSubjectId?: (tid: string) => Promise<string | null>;
              getSubjectSelectionNumbers?: (sid: string) => Promise<Array<{ id: string; taskId: string; notebook_page_number: number | null }>>;
            };
            let existingNumbered: Array<{ id: string; taskId: string; notebook_page_number: number | null }> = [];
            if (fastRepo.getTaskSubjectId && fastRepo.getSubjectSelectionNumbers) {
              const sid = await fastRepo.getTaskSubjectId(taskId);
              if (sid) existingNumbered = await fastRepo.getSubjectSelectionNumbers(sid);
            } else {
              const targetTask = await repo.getTaskDetail(taskId, true);
              if (targetTask) {
                const subjectTasks = await repo.listTasks({ subjectId: targetTask.subject_id }, true);
                const details = await Promise.all(
                  subjectTasks.map((t) => repo.getTaskDetail(t.id, true).catch(() => null))
                );
                for (const d of details) {
                  if (!d) continue;
                  for (const sel of d.selections ?? []) {
                    if (sel.selected_page && sel.notebook_page_number != null) {
                      existingNumbered.push({
                        id: sel.id,
                        taskId: d.id,
                        notebook_page_number: sel.notebook_page_number,
                      });
                    }
                  }
                }
              }
            }
            if (existingNumbered.length > 0) {
              const shifts = computeNonDestructiveShift(existingNumbered, incomingNumbers);
              if (shifts.length > 0) {
                const taskBySel = new Map(existingNumbered.map((e) => [e.id, e.taskId]));
                await Promise.all(
                  shifts.map((sh) =>
                    repo.updateNotebookSlotNumber(
                      req.authUser!.id,
                      taskBySel.get(sh.id) || taskId,
                      sh.id,
                      sh.notebook_page_number
                    )
                  )
                );
              }
            }
          } catch (shiftErr) {
            console.warn('[non-destructive shift] Skipped auto-shift:', shiftErr);
          }
        }

        const submission = await repo.createSubmission({
          taskId,
          contributorId: req.authUser!.id,
          academicDate,
          notes: req.body.notes ? String(req.body.notes).slice(0, 500) : null,
          confirmationChecked: true,
          status: requestedStatus,
          pages: uploadedPages,
        });

        uploadedStoragePaths.length = 0;
        await notifyAdminsOfActivity({
          event: 'New Notebook Work Uploaded',
          actor: `${req.authUser!.display_name} (Roll ${req.authUser!.roll_number})`,
          summary: `Uploaded ${uploadedPages.length} ${uploadedPages.length === 1 ? 'page' : 'pages'} for ${academicDate}.`,
          details: { Date: academicDate, Pages: uploadedPages.length, Status: requestedStatus },
        });
        res.status(201).json({ submission, taskId });
      } catch (err) {
        if (storageForCleanup && uploadedStoragePaths.length > 0) {
          await storageForCleanup.deleteObjects('notebook-pages', uploadedStoragePaths).catch((cleanupError) => {
            console.error('[submission cleanup] Could not remove upload objects after request failure:', cleanupError);
          });
        }
        res.status(400).json({ error: safeApiError(err, 'Submission upload failed') });
      }
    }
  );

  app.post(
    '/api/submissions/:id/pages',
    requireApproved,
    imageUpload.array('files', 60),
    async (req: AuthenticatedRequest, res: Response) => {
      let storageForCleanup: PrivateStorageService | null = null;
      const uploadedStoragePaths: string[] = [];
      try {
        const files = (req.files as Express.Multer.File[]) || [];
        if (files.length === 0) {
          res.status(400).json({ error: 'Attach at least one file to append.' });
          return;
        }
        let rawPageMeta: unknown;
        try {
          rawPageMeta = JSON.parse(String(req.body.pageMeta || 'null'));
        } catch {
          res.status(400).json({ error: 'Page metadata is invalid JSON.' });
          return;
        }
        const pageMeta = validateUploadPageMetadata(rawPageMeta, files.length);
        for (const f of files) {
          const validationError = validateSubmissionFileBuffer(f);
          if (validationError) {
            res.status(400).json({ error: validationError });
            return;
          }
        }
        const { repo, storage } = getBackendServices();
        storageForCleanup = storage;
        const submissionId = String(req.params.id);
        const existing = (await repo.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
        if (!existing) {
          res.status(404).json({ error: 'Submission not found' });
          return;
        }
        if (req.authUser!.role !== 'owner' && existing.contributor_id !== req.authUser!.id) {
          res.status(403).json({ error: 'You do not have permission to append pages to this submission.' });
          return;
        }

        const batchId = crypto.randomUUID();
        const pages = files.map((f, idx) => {
          const ext = extFromMime(f.mimetype);
          const storagePath = `class5/${existing.academic_date}/${existing.task_id}/${batchId}_a${idx + 1}.${ext}`;
          const meta = pageMeta[idx];
          return {
            pageNumber: (existing.pages.length || 0) + idx + 1,
            displayPosition: meta.displayPosition ?? (existing.pages.length || 0) + idx + 1,
            notebookPageNumber: meta.notebookPageNumber ?? null,
            storageBucket: 'notebook-pages' as const,
            storagePath,
            originalFilename: f.originalname.slice(0, 140),
            mimeType: f.mimetype,
            fileSizeBytes: f.buffer.byteLength,
            width: meta.width,
            height: meta.height,
            rotation: normalizeRotation(meta.rotation),
          };
        });
        for (let start = 0; start < files.length; start += 8) {
          const batch = files.slice(start, start + 8);
          const results = await Promise.allSettled(batch.map(async (file, offset) => {
            const page = pages[start + offset];
            await storage.uploadObject(page.storageBucket, page.storagePath, file.buffer, file.mimetype);
            return page.storagePath;
          }));
          for (const result of results) {
            if (result.status === 'fulfilled') uploadedStoragePaths.push(result.value);
          }
          const failedUpload = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (failedUpload) throw failedUpload.reason;
        }
        const submission = await repo.appendSubmissionPages(
          req.authUser!.id,
          req.authUser!.role === 'owner' ? 'owner' : 'student',
          submissionId,
          pages
        );
        uploadedStoragePaths.length = 0;
        await notifyAdminsOfActivity({
          event: 'More Pages Added to Submission',
          actor: `${req.authUser!.display_name} (Roll ${req.authUser!.roll_number})`,
          summary: `Added ${pages.length} more ${pages.length === 1 ? 'page' : 'pages'} to an existing submission.`,
          details: { SubmissionId: submissionId, AddedPages: pages.length },
        });
        res.json({ submission });
      } catch (err) {
        if (storageForCleanup && uploadedStoragePaths.length > 0) {
          await storageForCleanup.deleteObjects('notebook-pages', uploadedStoragePaths).catch(() => undefined);
        }
        res.status(400).json({ error: safeApiError(err, 'Failed to append pages') });
      }
    }
  );

  app.put(
    '/api/submissions/:id/pages/:pageId/replace',
    requireApproved,
    imageUpload.single('file'),
    async (req: AuthenticatedRequest, res: Response) => {
      let storageForCleanup: PrivateStorageService | null = null;
      let uploadedPath: string | null = null;
      try {
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Attach a replacement file.' });
          return;
        }
        const validationError = validateSubmissionFileBuffer(file);
        if (validationError) {
          res.status(400).json({ error: validationError });
          return;
        }
        let rawMeta: unknown;
        try {
          rawMeta = JSON.parse(String(req.body.pageMeta || 'null'));
        } catch {
          rawMeta = [{ width: 0, height: 0, rotation: 0 }];
        }
        const meta = validateUploadPageMetadata(Array.isArray(rawMeta) ? rawMeta : [rawMeta], 1)[0];
        const { repo, storage } = getBackendServices();
        storageForCleanup = storage;
        const submissionId = String(req.params.id);
        const pageId = String(req.params.pageId);
        const existing = (await repo.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
        if (!existing) {
          res.status(404).json({ error: 'Submission not found' });
          return;
        }
        if (req.authUser!.role !== 'owner' && existing.contributor_id !== req.authUser!.id) {
          res.status(403).json({ error: 'You do not have permission to replace this page.' });
          return;
        }
        const ext = extFromMime(file.mimetype);
        const storagePath = `class5/${existing.academic_date}/${existing.task_id}/${crypto.randomUUID()}_r.${ext}`;
        await storage.uploadObject('notebook-pages', storagePath, file.buffer, file.mimetype);
        uploadedPath = storagePath;
        const submission = await repo.replaceSubmissionPage(
          req.authUser!.id,
          req.authUser!.role === 'owner' ? 'owner' : 'student',
          submissionId,
          pageId,
          {
            pageNumber: 1,
            storageBucket: 'notebook-pages',
            storagePath,
            originalFilename: file.originalname.slice(0, 140),
            mimeType: file.mimetype,
            fileSizeBytes: file.buffer.byteLength,
            width: meta.width,
            height: meta.height,
            rotation: normalizeRotation(meta.rotation),
          }
        );
        uploadedPath = null;
        res.json({ submission });
      } catch (err) {
        if (storageForCleanup && uploadedPath) {
          await storageForCleanup.deleteObjects('notebook-pages', [uploadedPath]).catch(() => undefined);
        }
        res.status(400).json({ error: safeApiError(err, 'Failed to replace page') });
      }
    }
  );

  app.put(
    '/api/submissions/:id/pages/reorder',
    requireApproved,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({
          orderedPageIds: z.array(z.string().min(1)).min(1),
          expectedVersion: z.number().int().positive().optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Provide ordered page IDs.' });
          return;
        }
        const { repo } = getBackendServices();
        const submission = await repo.reorderSubmissionPages(
          req.authUser!.id,
          req.authUser!.role === 'owner' ? 'owner' : 'student',
          String(req.params.id),
          parsed.data.orderedPageIds,
          parsed.data.expectedVersion
        );
        res.json({ submission });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to reorder submission pages') });
      }
    }
  );

  app.patch(
    '/api/submissions/:id/pages/metadata',
    requireApproved,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({
          updates: z.array(
            z.object({
              pageId: z.string().min(1),
              notebook_page_number: z.number().int().min(1).max(9999).nullable().optional(),
              is_excluded: z.boolean().optional(),
              rotation: z.number().int().optional(),
            })
          ).min(1),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid page metadata updates.' });
          return;
        }
        const { repo } = getBackendServices();
        const submission = await repo.updateSubmissionPageMetadata(
          req.authUser!.id,
          req.authUser!.role === 'owner' ? 'owner' : 'student',
          String(req.params.id),
          parsed.data.updates
        );
        res.json({ submission });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to update page metadata') });
      }
    }
  );

  app.patch(
    '/api/submissions/:id/lifecycle',
    requireApproved,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({
          status: z.enum(['draft', 'uploading', 'submitted', 'under_review', 'changes_requested', 'approved', 'finalized']),
          review_note: z.string().trim().max(500).nullable().optional(),
          expectedVersion: z.number().int().positive().optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid lifecycle update payload.' });
          return;
        }
        const { repo } = getBackendServices();
        const submission = await repo.updateSubmissionLifecycle(
          req.authUser!.id,
          req.authUser!.role === 'owner' ? 'owner' : 'student',
          String(req.params.id),
          parsed.data
        );
        res.json({ submission });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to update submission status') });
      }
    }
  );

  app.patch(
    '/api/submissions/:id/moderate',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({
          is_hidden: z.boolean(),
          hidden_reason: z.string().trim().max(300).nullable().optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid moderation payload' });
          return;
        }
        const { repo } = getBackendServices();
        const submission = await repo.moderateSubmissionByOwner(
          req.authUser!.id,
          String(req.params.id),
          parsed.data
        );
        res.json({ submission });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Moderation failed') });
      }
    }
  );

  app.post('/api/submissions/:id/approve', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        chapterId: z.string().trim().nullable().optional(),
        conflictStrategy: z.enum(['fail', 'replace', 'shift']).optional(),
        pageNumbers: z.record(z.string(), z.number().int().min(1).max(9999).nullable()).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid approval payload' });
        return;
      }
      const { repo } = getBackendServices();
      const result = await repo.approveSubmissionByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to approve work') });
    }
  });

  app.post('/api/submissions/bulk-approve', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        submissionIds: z.array(z.string().uuid()).min(1).max(50),
        conflictStrategy: z.enum(['fail', 'replace', 'shift']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select between 1 and 50 valid submissions to approve.' });
        return;
      }
      const { repo } = getBackendServices();
      if (repo.bulkApproveSubmissionsByOwner) {
        const result = await repo.bulkApproveSubmissionsByOwner(req.authUser!.id, parsed.data.submissionIds, {
          conflictStrategy: parsed.data.conflictStrategy,
        });
        res.json(result);
        return;
      }
      const results: Array<{ submissionId: string; ok: boolean; error?: string }> = [];
      let approvedCount = 0;
      for (const sid of parsed.data.submissionIds) {
        try {
          await repo.approveSubmissionByOwner(req.authUser!.id, sid, {
            conflictStrategy: parsed.data.conflictStrategy,
          });
          approvedCount += 1;
          results.push({ submissionId: sid, ok: true });
        } catch (err) {
          results.push({ submissionId: sid, ok: false, error: err instanceof Error ? err.message : 'Approval failed' });
        }
      }
      res.json({ approvedCount, results });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Bulk approval failed') });
    }
  });

  app.get('/api/submissions/:id/duplicates', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      if (!repo.getSubmissionDuplicateReport) {
        res.json({ exactFileMatches: [], pageNumberConflicts: [], reservedNumberMatches: [] });
        return;
      }
      const report = await repo.getSubmissionDuplicateReport(String(req.params.id));
      res.json(report);
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Could not run duplicate check') });
    }
  });

  app.delete('/api/submissions/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      await repo.deleteSubmissionByOwner(
        req.authUser!.id,
        String(req.params.id),
        typeof req.body?.reason === 'string' ? req.body.reason : undefined
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to delete submission') });
    }
  });

  app.post('/api/submissions/permanent-delete', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    const schema = z.object({
      submissionIds: z.array(z.string().uuid()).min(1).max(100),
      reason: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select between 1 and 100 valid submissions to permanently delete.' });
      return;
    }
    try {
      const { repo } = getBackendServices();
      const deletedCount = await repo.permanentlyDeleteSubmissionsByOwner(
        req.authUser!.id,
        parsed.data.submissionIds,
        parsed.data.reason
      );
      res.json({ deletedCount });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to permanently delete submissions') });
    }
  });

  // --------------------------------------------------------------------------
  // Digital Notebook Page Selection, Replacement, Reordering & Version History
  // --------------------------------------------------------------------------
  app.post(
    '/api/notebook/tasks/:taskId/slots/:slotNumber/select',
    requireApproved,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const slotNumber = Number(req.params.slotNumber);
        if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 100) {
          res.status(400).json({ error: 'Invalid page slot number.' });
          return;
        }

        const schema = z.object({
          submissionPageId: z.string().nullable().optional(),
          rotationOverride: z.number().int().optional(),
          slotStatus: z
            .enum([
              'awaiting_review',
              'available_alternatives',
              'selected',
              'needs_replacement',
              'missing',
              'finalised',
            ])
            .optional(),
          includeInCompilation: z.boolean().optional(),
          note: z.string().trim().max(300).nullable().optional(),
          reason: z.string().trim().max(300).nullable().optional(),
          actionType: z
            .enum([
              'select',
              'replace',
              'restore',
              'rotate',
              'remove_from_compilation',
              'mark_missing',
              'mark_needs_replacement',
              'student_suggestion',
            ])
            .optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid notebook slot update payload.' });
          return;
        }

        const { repo } = getBackendServices();
        const selection = await repo.selectNotebookPage(
          req.authUser!.id,
          req.authUser!.role,
          String(req.params.taskId),
          slotNumber,
          {
            submissionPageId: parsed.data.submissionPageId ?? null,
            rotationOverride: parsed.data.rotationOverride,
            slotStatus: parsed.data.slotStatus,
            includeInCompilation: parsed.data.includeInCompilation,
            note: parsed.data.note,
            reason: parsed.data.reason,
            actionType: parsed.data.actionType,
          }
        );
        res.json({ selection });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to update page slot') });
      }
    }
  );

  app.post(
    '/api/notebook/tasks/:taskId/slots',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { repo } = getBackendServices();
        const selection = await repo.addNotebookSlot(
          req.authUser!.id,
          String(req.params.taskId),
          typeof req.body?.note === 'string' ? req.body.note : null
        );
        res.status(201).json({ selection });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to add page slot') });
      }
    }
  );

  app.put(
    '/api/notebook/tasks/:taskId/slots/reorder',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({ orderedSelectionIds: z.array(z.string().min(1)).min(1) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Provide ordered selection IDs.' });
          return;
        }
        const { repo } = getBackendServices();
        const selections = await repo.reorderNotebookSlots(
          req.authUser!.id,
          String(req.params.taskId),
          parsed.data.orderedSelectionIds
        );
        res.json({ selections });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to reorder slots') });
      }
    }
  );

  app.post(
    '/api/notebook/slots/bulk-delete',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({ selectionIds: z.array(z.string().min(1)).min(1) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Select at least one page to delete.' });
          return;
        }
        const { repo } = getBackendServices();
        const deletedCount = await repo.deleteNotebookSlots(req.authUser!.id, parsed.data.selectionIds);
        res.json({ deletedCount });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to delete selected pages') });
      }
    }
  );

  app.post(
    '/api/notebook/subjects/:subjectId/clear-all',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const subjectId = String(req.params.subjectId);
        const bodySchema = z
          .object({
            taskId: z.string().min(1).optional(),
            chapterId: z.string().min(1).optional(),
          })
          .optional();
        const parsed = bodySchema.safeParse(req.body ?? {});
        const filterTaskId = parsed.success ? parsed.data?.taskId : undefined;
        const filterChapterId = parsed.success ? parsed.data?.chapterId : undefined;

        const { repo } = getBackendServices();
        const allSubjectTasks = await repo.listTasks({ subjectId, includeMerged: true }, true);
        const scopedTasks = filterTaskId
          ? allSubjectTasks.filter((t) => t.id === filterTaskId)
          : filterChapterId
            ? allSubjectTasks.filter((t) => t.chapter_id === filterChapterId || t.id === filterChapterId)
            : allSubjectTasks;

        // Clear ONLY notebook page slots belonging strictly to the opened subject/chapter.
        // Never deletes student uploads/submissions in the Upload Inbox or pages from other subjects!
        const selectionIds: string[] = [];
        for (const t of scopedTasks) {
          const detail = await repo.getTaskDetail(t.id, true);
          for (const sel of detail?.selections ?? []) {
            if (sel?.id) selectionIds.push(sel.id);
          }
        }

        const deletedPagesCount =
          selectionIds.length > 0
            ? await repo.deleteNotebookSlots(req.authUser!.id, selectionIds)
            : 0;

        if (!filterTaskId && !filterChapterId) {
          await repo.reorderSubjectPages(req.authUser!.id, subjectId, []);
        }

        res.json({
          deletedPagesCount,
          deletedTasksCount: 0,
          scope: filterTaskId || filterChapterId ? 'chapter' : 'subject',
        });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to clear notebook pages') });
      }
    }
  );

  app.post(
    '/api/notebook/slots/:selectionId/move',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({ targetTaskId: z.string().min(1) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Provide targetTaskId.' });
          return;
        }
        const { repo } = getBackendServices();
        const selection = await repo.moveNotebookSlotToTask(
          req.authUser!.id,
          String(req.params.selectionId),
          parsed.data.targetTaskId
        );
        res.json({ selection });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to move page to chapter') });
      }
    }
  );

  app.patch(
    '/api/notebook/tasks/:taskId/slots/:selectionId/number',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({
          notebookPageNumber: z.number().int().min(1).max(9999).nullable(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Provide a valid notebook page number (1-9999) or null.' });
          return;
        }
        const { repo } = getBackendServices();
        const selection = await repo.updateNotebookSlotNumber(
          req.authUser!.id,
          String(req.params.taskId),
          String(req.params.selectionId),
          parsed.data.notebookPageNumber
        );
        res.json({ selection });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to update notebook page number') });
      }
    }
  );

  app.get(
    '/api/notebook/subjects/:subjectId/reserved-pages',
    requireApproved,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const subjectId = String(req.params.subjectId);
        const { repo } = getBackendServices();
        if (repo.getSubjectNotebookTree) {
          const tree = await repo.getSubjectNotebookTree(subjectId, req.authUser!.role === 'owner');
          const reservedPages = tree.pages
            .filter((p) => p.notebook_page_number != null && p.notebook_page_number >= 1)
            .map((p) => ({
              notebook_page_number: p.notebook_page_number as number,
              task_id: p.task_id,
              task_title: p.chapter_title || p.task_title,
              academic_date: p.academic_date,
              selection_id: p.selection_id,
              contributor_name: p.page?.contributor_name || 'Student',
            }))
            .sort((a, b) => a.notebook_page_number - b.notebook_page_number);
          res.json({
            reservedPages,
            openReservations: tree.reservedPages,
            nextPageNumber: tree.nextPageNumber,
            archivedNumbers: tree.archivedNumbers,
          });
          return;
        }
        res.json({ reservedPages: [], openReservations: [], nextPageNumber: 1, archivedNumbers: [] });
      } catch (err) {
        res.status(500).json({ error: safeApiError(err, 'Failed to check reserved pages') });
      }
    }
  );

  app.put(
    '/api/notebook/subjects/:subjectId/pages/reorder',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({ orderedSelectionIds: z.array(z.string().min(1)) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Provide ordered selection IDs.' });
          return;
        }
        const { repo } = getBackendServices();
        const orderedSelectionIds = await repo.reorderSubjectPages(
          req.authUser!.id,
          String(req.params.subjectId),
          parsed.data.orderedSelectionIds
        );
        res.json({ orderedSelectionIds });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to reorder subject pages') });
      }
    }
  );

  app.put(
    '/api/notebook/subjects/:subjectId/tasks/reorder',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const schema = z.object({ orderedTaskIds: z.array(z.string().uuid()).min(1) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid task order list.' });
          return;
        }
        const { repo } = getBackendServices();
        const tasks = await repo.reorderSubjectTasksByOwner(
          req.authUser!.id,
          String(req.params.subjectId),
          parsed.data.orderedTaskIds
        );
        res.json({ tasks });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to reorder subject tasks') });
      }
    }
  );

  // --------------------------------------------------------------------------
  // Chapters, Subject Notebook Tree, Reservations & Page Organization
  // --------------------------------------------------------------------------
  app.get('/api/chapters', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined;
      const chapters = repo.listChapters ? await repo.listChapters(subjectId) : [];
      res.json({ chapters });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load chapters') });
    }
  });

  app.post('/api/chapters', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        subjectId: z.string().trim().min(1),
        title: z.string().trim().min(1).max(180),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide subject and chapter title.' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.ensureChapter) {
        res.status(400).json({ error: 'Chapters endpoint unavailable' });
        return;
      }
      const chapter = await repo.ensureChapter(req.authUser!.id, parsed.data.subjectId, parsed.data.title);
      res.status(201).json({ chapter });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Unable to create chapter') });
    }
  });

  app.patch('/api/chapters/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        title: z.string().trim().min(1).max(180).optional(),
        display_order: z.number().int().min(1).optional(),
        is_archived: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chapter update' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.updateChapterByOwner) {
        res.status(400).json({ error: 'Chapter update unavailable' });
        return;
      }
      const chapter = await repo.updateChapterByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json({ chapter });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update chapter') });
    }
  });

  app.delete('/api/chapters/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({ reason: z.string().trim().max(300).optional() }).optional();
      const parsed = schema.safeParse(req.body ?? {});
      const { repo } = getBackendServices();
      if (!repo.deleteChapterByOwner) {
        res.status(400).json({ error: 'Chapter deletion unavailable' });
        return;
      }
      const result = await repo.deleteChapterByOwner(
        req.authUser!.id,
        String(req.params.id),
        parsed.success ? parsed.data?.reason : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to delete chapter') });
    }
  });

  app.put('/api/notebook/subjects/:subjectId/chapters/reorder', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({ orderedChapterIds: z.array(z.string().min(1)).min(1) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide ordered chapter IDs.' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.reorderSubjectChaptersByOwner) {
        res.json({ chapters: [] });
        return;
      }
      const chapters = await repo.reorderSubjectChaptersByOwner(
        req.authUser!.id,
        String(req.params.subjectId),
        parsed.data.orderedChapterIds
      );
      res.json({ chapters });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to reorder chapters') });
    }
  });

  app.get('/api/notebook/subjects/:subjectId/tree', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      if (!repo.getSubjectNotebookTree) {
        res.status(400).json({ error: 'Notebook tree unavailable' });
        return;
      }
      const tree = await repo.getSubjectNotebookTree(
        String(req.params.subjectId),
        req.authUser!.role === 'owner'
      );
      res.json(tree);
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to load subject notebook') });
    }
  });

  app.post('/api/notebook/pages/:selectionId/move-chapter', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({ targetChapterId: z.string().trim().min(1) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select a destination chapter.' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.moveNotebookPageToChapter) {
        res.status(400).json({ error: 'Move chapter unavailable' });
        return;
      }
      const selection = await repo.moveNotebookPageToChapter(
        req.authUser!.id,
        String(req.params.selectionId),
        parsed.data.targetChapterId
      );
      res.json({ selection });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to move page to chapter') });
    }
  });

  app.post('/api/notebook/pages/:selectionId/archive', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        archived: z.boolean().default(true),
        reason: z.string().trim().max(300).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid archive request.' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.archiveNotebookPage) {
        res.status(400).json({ error: 'Archive unavailable' });
        return;
      }
      await repo.archiveNotebookPage(
        req.authUser!.id,
        String(req.params.selectionId),
        parsed.data.archived,
        parsed.data.reason
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to archive page') });
    }
  });

  app.post('/api/notebook/subjects/:subjectId/reservations', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        chapterId: z.string().trim().nullable().optional(),
        notebookPageNumber: z.number().int().min(1).max(9999),
        label: z.string().trim().max(160).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide a valid page number to reserve.' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.reserveNotebookPageNumber) {
        res.status(400).json({ error: 'Page reservation unavailable' });
        return;
      }
      const reservation = await repo.reserveNotebookPageNumber(req.authUser!.id, {
        subjectId: String(req.params.subjectId),
        chapterId: parsed.data.chapterId ?? null,
        notebookPageNumber: parsed.data.notebookPageNumber,
        label: parsed.data.label ?? null,
      });
      res.status(201).json({ reservation });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to reserve page number') });
    }
  });

  app.delete('/api/notebook/reservations/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      if (repo.cancelReservedPageNumber) {
        await repo.cancelReservedPageNumber(req.authUser!.id, String(req.params.id));
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to cancel reservation') });
    }
  });

  app.post(
    '/api/notebook/history/:historyId/restore',
    requireOwner,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { repo } = getBackendServices();
        const selection = await repo.restorePageVersion(
          req.authUser!.id,
          String(req.params.historyId),
          typeof req.body?.reason === 'string' ? req.body.reason : null
        );
        res.json({ selection });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to restore previous page') });
      }
    }
  );

  // --------------------------------------------------------------------------
  // Reports
  // --------------------------------------------------------------------------
  app.get('/api/reports', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const reports = await repo.listReports(req.authUser!.id, req.authUser!.role === 'owner');
      res.json({ reports });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load reports') });
    }
  });

  app.post('/api/reports', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        taskId: z.string().min(1),
        submissionId: z.string().min(1),
        submissionPageId: z.string().nullable().optional(),
        reasonCategory: z.enum([
          'unclear_photo',
          'incomplete_work',
          'wrong_subject_or_date',
          'potential_error',
          'inappropriate',
          'other',
        ]),
        details: z.string().trim().min(3, 'Please describe the issue briefly').max(600),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid report payload' });
        return;
      }
      const { repo } = getBackendServices();
      const report = await repo.createReport({
        ...parsed.data,
        reportedBy: req.authUser!.id,
      });
      await notifyAdminsOfActivity({
        event: 'New Page Issue Reported',
        actor: `${req.authUser!.display_name} (Roll ${req.authUser!.roll_number})`,
        summary: parsed.data.details,
        details: { Category: parsed.data.reasonCategory, TaskId: parsed.data.taskId },
      });
      res.status(201).json({ report });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to submit report') });
    }
  });

  app.patch('/api/reports/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        status: z.enum(['open', 'reviewed', 'resolved', 'dismissed']),
        owner_note: z.string().trim().max(400).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid report update' });
        return;
      }
      const { repo } = getBackendServices();
      const report = await repo.reviewReportByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update report') });
    }
  });

  // --------------------------------------------------------------------------
  // PDF Compilation & Versioned Archive
  // --------------------------------------------------------------------------
  app.get('/api/pdfs', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const archives = await repo.listPdfArchives(req.authUser!.role === 'owner');
      res.json({ archives });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to list PDF archives') });
    }
  });

  app.get('/api/pdfs/compile', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const pdfType = String(req.query.pdfType || 'daily_combined');
      if (
        pdfType !== 'daily_combined' &&
        pdfType !== 'subject_notebook' &&
        pdfType !== 'complete_class_notebook'
      ) {
        res.status(400).json({ error: 'Invalid PDF type' });
        return;
      }
      const { repo } = getBackendServices();
      const payload = await repo.buildPdfCompilationPayload({
        pdfType,
        academicDate: typeof req.query.academicDate === 'string' ? req.query.academicDate : null,
        subjectId: typeof req.query.subjectId === 'string' ? req.query.subjectId : null,
      });
      res.json(payload);
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Compilation failed') });
    }
  });

  app.post(
    '/api/pdfs/publish',
    requireOwner,
    pdfUpload.single('pdf'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const file = req.file;
        if (!file || !validatePdfMagicBytes(file.buffer)) {
          res.status(400).json({ error: 'Upload a valid generated PDF file.' });
          return;
        }
        const pdfType = String(req.body.pdfType || '');
        if (
          pdfType !== 'daily_combined' &&
          pdfType !== 'subject_notebook' &&
          pdfType !== 'complete_class_notebook'
        ) {
          res.status(400).json({ error: 'Invalid PDF archive type.' });
          return;
        }

        let warnings: string[] = [];
        try {
          warnings = JSON.parse(String(req.body.generationWarnings || '[]'));
        } catch {
          warnings = [];
        }

        const { repo } = getBackendServices();
        const archive = await repo.savePublishedPdfArchive({
          actorId: req.authUser!.id,
          pdfType,
          subjectId: req.body.subjectId ? String(req.body.subjectId) : null,
          academicDate: req.body.academicDate ? String(req.body.academicDate) : null,
          title: String(req.body.title || 'Class 5 Digital Notebook').slice(0, 180),
          pdfBuffer: file.buffer,
          pageCount: Math.max(1, Number(req.body.pageCount) || 1),
          taskCount: Math.max(0, Number(req.body.taskCount) || 0),
          missingPagesCount: Math.max(0, Number(req.body.missingPagesCount) || 0),
          generationWarnings: warnings,
        });
        res.status(201).json({ archive });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'PDF publication failed') });
      }
    }
  );

  app.patch('/api/pdfs/:id/status', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({ status: z.enum(['draft', 'published', 'archived']) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status' });
        return;
      }
      const { repo } = getBackendServices();
      const archive = await repo.updatePdfArchiveStatus(
        req.authUser!.id,
        String(req.params.id),
        parsed.data.status
      );
      res.json({ archive });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update PDF status') });
    }
  });

  // --------------------------------------------------------------------------
  // Owner Admin Panel Routes
  // --------------------------------------------------------------------------
  app.get('/api/admin/students', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo, storage } = getBackendServices();
      const studentsRaw = await repo.listStudents();
      const students = await Promise.all(studentsRaw.map((st) => withSignedAvatar(storage, st)));
      res.json({ students });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to list students') });
    }
  });

  app.patch('/api/admin/students/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        display_name: z.string().trim().min(2).max(80).optional(),
        roll_number: z.string().trim().min(1).max(24).optional(),
        email: z.string().trim().email().optional(),
        contact: studentContactSchema.nullable().optional(),
        status: z.enum(['pending', 'approved', 'suspended']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid student update' });
        return;
      }
      const { repo } = getBackendServices();
      const student = await repo.updateStudentByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json({ student });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update student') });
    }
  });

  app.delete('/api/admin/students/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const reason = z.string().trim().max(240).optional().safeParse(req.body?.reason);
      if (!reason.success) {
        res.status(400).json({ error: 'Removal reason must be 240 characters or fewer.' });
        return;
      }
      const { repo } = getBackendServices();
      const student = await repo.removeStudentByOwner(
        req.authUser!.id,
        String(req.params.id),
        reason.data
      );
      res.json({ student, historyPreserved: true });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to remove student account') });
    }
  });

  app.patch('/api/admin/subjects/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(80).optional(),
        short_name: z.string().trim().min(2).max(30).optional(),
        is_active: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid subject update' });
        return;
      }
      const { repo } = getBackendServices();
      const subject = await repo.updateSubjectByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json({ subject });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update subject') });
    }
  });

  app.post('/api/admin/subjects', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(80),
        short_name: z.string().trim().min(2).max(20),
        code: z.string().trim().max(12).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid subject name and short name.' });
        return;
      }
      const { repo } = getBackendServices();
      const subject = await repo.createSubjectByOwner(req.authUser!.id, parsed.data);
      res.status(201).json({ subject });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to create subject') });
    }
  });

  app.patch('/api/admin/class', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        description: z.string().trim().max(300).nullable().optional(),
        academic_year: z.string().trim().min(4).max(20).optional(),
        invite_code: z.string().trim().min(4).max(40).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid class settings' });
        return;
      }
      const { repo } = getBackendServices();
      const classInfo = await repo.updateClassSettings(req.authUser!.id, parsed.data);
      res.json({ classInfo });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update class settings') });
    }
  });

  app.get('/api/feedback', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const feedback = await repo.listFeedback(req.authUser!.id, req.authUser!.role === 'owner');
      res.json({ feedback });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load feedback') });
    }
  });

  app.post('/api/feedback', requireApproved, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        category: z.enum(['general', 'notebook_pages', 'bug_report', 'feature_request']),
        subjectId: z.string().uuid().nullable().optional(),
        rating: z.number().int().min(1).max(5).default(5),
        message: z.string().trim().min(3).max(1000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please write a clear feedback message (3–1000 characters).' });
        return;
      }
      const { repo } = getBackendServices();
      const feedback = await repo.createFeedback({
        studentId: req.authUser!.id,
        category: parsed.data.category,
        subjectId: parsed.data.subjectId ?? null,
        rating: parsed.data.rating,
        message: parsed.data.message,
      });
      await notifyAdminsOfActivity({
        event: 'New Student Feedback',
        actor: `${req.authUser!.display_name} (Roll ${req.authUser!.roll_number})`,
        summary: parsed.data.message,
        details: { Category: parsed.data.category, Rating: `${parsed.data.rating}/5` },
      });
      res.status(201).json({ feedback });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to submit feedback') });
    }
  });

  app.patch('/api/feedback/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        status: z.enum(['open', 'reviewed', 'resolved']),
        owner_reply: z.string().trim().max(600).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid feedback review payload' });
        return;
      }
      const { repo } = getBackendServices();
      const feedback = await repo.reviewFeedbackByOwner(req.authUser!.id, String(req.params.id), parsed.data);
      res.json({ feedback });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update feedback') });
    }
  });

  // --------------------------------------------------------------------------
  // Live App Config (No-Code Remote CMS)
  // --------------------------------------------------------------------------
  app.get('/api/app-config', async (_req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const { repo } = getBackendServices();
      const saved = repo.getLiveAppConfig ? await repo.getLiveAppConfig() : null;
      const config = mergeLiveAppConfig(saved as Parameters<typeof mergeLiveAppConfig>[0]);
      res.json({ config });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load live app config') });
    }
  });

  app.get('/api/app-config/media', async (req: Request, res: Response) => {
    try {
      const storagePath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
      if (!storagePath || !storagePath.startsWith('cms/') || storagePath.includes('..')) {
        res.status(400).json({ error: 'Invalid media path' });
        return;
      }
      const { storage } = getBackendServices();
      const signed = await storage.getSignedUrl('student-avatars', storagePath, 3600);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.redirect(302, signed);
    } catch (err) {
      res.status(404).json({ error: safeApiError(err, 'Media not found') });
    }
  });

  app.post(
    '/api/admin/app-config/upload-image',
    requireOwner,
    avatarUpload.single('image'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const file = req.file;
        if (!file || !validateImageMagicBytes(file.buffer, file.mimetype)) {
          res.status(400).json({ error: 'Upload a valid JPG, PNG, or WebP image (max 3 MB).' });
          return;
        }
        const { storage } = getBackendServices();
        const ext = file.mimetype === 'image/png' ? 'png' : file.mimetype === 'image/webp' ? 'webp' : 'jpg';
        const storagePath = `cms/${crypto.randomUUID()}.${ext}`;
        await storage.uploadObject('student-avatars', storagePath, file.buffer, file.mimetype);
        res.json({ path: storagePath, url: `/api/app-config/media?path=${encodeURIComponent(storagePath)}` });
      } catch (err) {
        res.status(400).json({ error: safeApiError(err, 'Failed to upload image') });
      }
    }
  );

  app.put('/api/admin/app-config', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      if (!repo.saveLiveAppConfig) {
        res.status(400).json({ error: 'Live config updates unavailable' });
        return;
      }
      const existing = repo.getLiveAppConfig ? await repo.getLiveAppConfig() : null;
      const prev = mergeLiveAppConfig(existing as Parameters<typeof mergeLiveAppConfig>[0]);
      const incoming = (req.body?.config ?? req.body ?? {}) as Record<string, unknown>;
      const next = mergeLiveAppConfig({
        ...prev,
        ...(incoming as Partial<typeof prev>),
        version: (prev.version || 1) + 1,
        updated_at: new Date().toISOString(),
      });
      await repo.saveLiveAppConfig(req.authUser!.id, next as unknown as Record<string, unknown>);
      res.json({ config: next });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to save live app config') });
    }
  });

  app.get('/api/scoreboard', requireApproved, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const scoreboard = repo.listScoreboard ? await repo.listScoreboard() : [];
      res.json({ scoreboard });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load scoreboard') });
    }
  });

  app.get('/api/admin/scoreboard', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const scoreboard = repo.listAdminScoreboard ? await repo.listAdminScoreboard() : [];
      res.json({ scoreboard });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load admin scoreboard') });
    }
  });

  app.patch('/api/admin/scoreboard/:studentId', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const schema = z.object({
        display_alias: z.string().trim().max(80).nullable().optional(),
        score_points: z.number().int().min(0).max(1_000_000).optional(),
        badge_title: z.string().trim().max(60).nullable().optional(),
        admin_note: z.string().trim().max(300).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid scoreboard update' });
        return;
      }
      const { repo } = getBackendServices();
      if (!repo.updateStudentScoreByOwner) {
        res.status(400).json({ error: 'Scoreboard updates unavailable' });
        return;
      }
      const entry = await repo.updateStudentScoreByOwner(
        req.authUser!.id,
        String(req.params.studentId),
        parsed.data
      );
      res.json({ entry });
    } catch (err) {
      res.status(400).json({ error: safeApiError(err, 'Failed to update student score') });
    }
  });

  app.get('/api/admin/audit-logs', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { repo } = getBackendServices();
      const limit = Number(req.query.limit) || 120;
      const offset = Number(req.query.offset) || 0;
      const logs = await repo.listAuditLogs(limit, offset);
      res.json({ logs });
    } catch (err) {
      res.status(500).json({ error: safeApiError(err, 'Failed to load audit logs') });
    }
  });

  // Multer & Express error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = safeApiError(err, 'Unexpected server error');
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err && Number.isInteger(err.statusCode)
        ? Number(err.statusCode)
        : 400;
    res.status(statusCode).json({ error: message });
  });

  return app;
}
