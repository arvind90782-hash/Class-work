// server.ts
import "dotenv/config";
import express2 from "express";
import fs3 from "node:fs";
import path4 from "node:path";
import { createServer as createViteServer } from "vite";

// server/app.ts
import crypto6 from "node:crypto";
import express from "express";
import multer from "multer";
import { z } from "zod";

// src/utils/academicDate.ts
var IST_TIMEZONE = "Asia/Kolkata";
function getTodayIstDate(now = /* @__PURE__ */ new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  return formatter.format(now);
}
function isValidAcademicDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function formatIstTimestamp(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  const formatted = new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIMEZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  }).format(dt);
  return `${formatted} IST`;
}

// src/utils/notebookRules.ts
function deriveEffectiveSlotStatus(input) {
  if (input.currentStatus === "missing") {
    return "missing";
  }
  if (input.currentStatus === "needs_replacement") {
    return "needs_replacement";
  }
  if (input.taskFinalised && input.selectedPageId && input.includeInCompilation) {
    return "finalised";
  }
  if (input.selectedPageId && input.includeInCompilation) {
    return input.currentStatus === "finalised" ? "finalised" : "selected";
  }
  if (input.alternativesCount > 1) {
    return "available_alternatives";
  }
  if (input.alternativesCount === 1) {
    return "awaiting_review";
  }
  return "missing";
}
function checkTaskFinalisationEligibility(slots) {
  const included = slots.filter((s) => s.include_in_compilation);
  const selectedIncluded = included.filter((s) => Boolean(s.selected_submission_page_id));
  const missingCount = included.filter((s) => s.slot_status === "missing" || !s.selected_submission_page_id).length;
  const needsReplacementCount = included.filter((s) => s.slot_status === "needs_replacement").length;
  if (selectedIncluded.length === 0) {
    return {
      canFinalise: false,
      reason: "Select at least one clear notebook page before finalising this task.",
      selectedIncludedCount: 0,
      missingCount,
      needsReplacementCount
    };
  }
  if (needsReplacementCount > 0) {
    return {
      canFinalise: false,
      reason: `${needsReplacementCount} page slot(s) are marked "Needs replacement". Replace or remove them from compilation first.`,
      selectedIncludedCount: selectedIncluded.length,
      missingCount,
      needsReplacementCount
    };
  }
  return {
    canFinalise: true,
    reason: null,
    selectedIncludedCount: selectedIncluded.length,
    missingCount,
    needsReplacementCount
  };
}
function normalizeRotation(deg) {
  const normalized = (Math.round(deg / 90) * 90 % 360 + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

// src/utils/taskIntelligence.ts
var STOP_WORDS = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "class",
  "work",
  "classwork",
  "homework",
  "notebook",
  "page",
  "pages",
  "chapter",
  "exercise",
  "lesson",
  "unit",
  "of",
  "in",
  "to",
  "on",
  "a",
  "an"
]);
function normalizeAcademicTokens(text) {
  return text.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, " ").split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}
function daysBetween(dateA, dateB) {
  const msA = Date.parse(`${dateA}T00:00:00Z`);
  const msB = Date.parse(`${dateB}T00:00:00Z`);
  if (Number.isNaN(msA) || Number.isNaN(msB)) return 999;
  return Math.abs(Math.round((msA - msB) / (1e3 * 60 * 60 * 24)));
}
function findSimilarTasks(draft, existingTasks) {
  const draftTokens = new Set(
    normalizeAcademicTokens(`${draft.title} ${draft.chapter || ""} ${draft.exercise || ""}`)
  );
  if (draftTokens.size === 0 && !draft.chapter?.trim() && !draft.exercise?.trim()) {
    return [];
  }
  const results = [];
  for (const task of existingTasks) {
    if (task.subject_id !== draft.subjectId) continue;
    const gap = daysBetween(draft.academicDate, task.academic_date);
    if (gap > 4) continue;
    const reasons = [];
    let score = 0;
    if (gap === 0) {
      score += 0.25;
      reasons.push("Same academic date");
    } else if (gap <= 2) {
      score += 0.12;
      reasons.push(`Within ${gap} day${gap === 1 ? "" : "s"}`);
    }
    const candTokens = new Set(
      normalizeAcademicTokens(`${task.title} ${task.chapter || ""} ${task.exercise || ""}`)
    );
    let overlap = 0;
    for (const tok of draftTokens) {
      if (candTokens.has(tok)) overlap += 1;
    }
    const unionSize = (/* @__PURE__ */ new Set([...draftTokens, ...candTokens])).size;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;
    if (jaccard > 0) {
      score += jaccard * 0.55;
      if (overlap >= 2 || jaccard >= 0.4) {
        reasons.push("Similar title / topic");
      }
    }
    const draftEx = draft.exercise?.trim().toLowerCase();
    const taskEx = task.exercise?.trim().toLowerCase();
    if (draftEx && taskEx && (draftEx === taskEx || draftEx.includes(taskEx) || taskEx.includes(draftEx))) {
      score += 0.25;
      reasons.push(`Same exercise (${task.exercise})`);
    }
    const draftCh = draft.chapter?.trim().toLowerCase();
    const taskCh = task.chapter?.trim().toLowerCase();
    if (draftCh && taskCh && (draftCh === taskCh || draftCh.includes(taskCh) || taskCh.includes(draftCh))) {
      score += 0.15;
      reasons.push(`Same chapter (${task.chapter})`);
    }
    if (score >= 0.35 && (overlap > 0 || draftEx && taskEx === draftEx)) {
      results.push({
        task,
        score: Number(Math.min(1, score).toFixed(2)),
        matchReasons: reasons
      });
    }
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 4);
}

// server/db/index.ts
import { createClient as createClient2 } from "@supabase/supabase-js";

// server/storage.ts
import fs from "node:fs";
import path2 from "node:path";

// server/security.ts
import crypto from "node:crypto";
import path from "node:path";
var FALLBACK_SECRET = crypto.randomBytes(32).toString("hex");
function getSigningSecret() {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : FALLBACK_SECRET;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}
function createSessionToken(userId, role, classId, ttlSeconds = 60 * 60 * 24 * 7) {
  const now = Math.floor(Date.now() / 1e3);
  const payload = {
    sub: userId,
    role,
    classId,
    iat: now,
    exp: now + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", getSigningSecret()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1e3)) {
      return null;
    }
    if (payload.role !== "owner" && payload.role !== "student") {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
function createSignedStorageUrl(bucket, storagePath, ttlSeconds = 3600) {
  const exp = Math.floor(Date.now() / 1e3) + ttlSeconds;
  const data = `${bucket}:${storagePath}:${exp}`;
  const sig = crypto.createHmac("sha256", getSigningSecret()).update(data).digest("base64url");
  const params = new URLSearchParams({
    bucket,
    path: storagePath,
    exp: String(exp),
    sig
  });
  return `/api/storage/file?${params.toString()}`;
}
function verifySignedStorageSignature(bucket, storagePath, expStr, sig) {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1e3)) {
    return false;
  }
  const data = `${bucket}:${storagePath}:${exp}`;
  const expected = crypto.createHmac("sha256", getSigningSecret()).update(data).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}
var ALLOWED_BUCKETS = /* @__PURE__ */ new Set(["notebook-pages", "pdf-archives"]);
function resolveSafeStoragePath(baseDir, bucket, storagePath) {
  if (!ALLOWED_BUCKETS.has(bucket)) {
    throw new Error("Invalid storage bucket");
  }
  if (!storagePath || storagePath.includes("\0") || storagePath.startsWith("/") || storagePath.includes("\\")) {
    throw new Error("Invalid storage path");
  }
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, bucket, storagePath);
  const bucketRoot = path.resolve(normalizedBase, bucket);
  if (!resolved.startsWith(bucketRoot + path.sep)) {
    throw new Error("Path traversal attempt blocked");
  }
  return resolved;
}
function validateImageMagicBytes(buffer, mimeType) {
  if (!buffer || buffer.length < 12) return false;
  if (mimeType === "image/jpeg") {
    return buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  }
  if (mimeType === "image/png") {
    return buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71 && buffer[4] === 13 && buffer[5] === 10 && buffer[6] === 26 && buffer[7] === 10;
  }
  if (mimeType === "image/webp") {
    const riff = buffer.subarray(0, 4).toString("ascii") === "RIFF";
    const webp = buffer.subarray(8, 12).toString("ascii") === "WEBP";
    return riff && webp;
  }
  return false;
}
function validatePdfMagicBytes(buffer) {
  if (!buffer || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}
function parseCookieHeader(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

// server/storage.ts
var LocalPrivateStorageService = class _LocalPrivateStorageService {
  static resolveDefaultStorageDir() {
    if (process.env.CLASSWORK_STORAGE_DIR) return process.env.CLASSWORK_STORAGE_DIR;
    if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      return path2.join("/tmp", ".classwork_storage");
    }
    try {
      const defaultDir = path2.resolve(process.cwd(), ".classwork_storage");
      fs.mkdirSync(defaultDir, { recursive: true });
      return defaultDir;
    } catch {
      return path2.join("/tmp", ".classwork_storage");
    }
  }
  constructor(baseDir) {
    this.baseDir = baseDir || _LocalPrivateStorageService.resolveDefaultStorageDir();
    fs.mkdirSync(path2.join(this.baseDir, "notebook-pages"), { recursive: true });
    fs.mkdirSync(path2.join(this.baseDir, "pdf-archives"), { recursive: true });
  }
  async uploadObject(bucket, storagePath, buffer) {
    const fullPath = resolveSafeStoragePath(this.baseDir, bucket, storagePath);
    fs.mkdirSync(path2.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buffer);
  }
  async getSignedUrl(bucket, storagePath, ttlSeconds = 3600) {
    return createSignedStorageUrl(bucket, storagePath, ttlSeconds);
  }
  async readLocalObject(bucket, storagePath) {
    const fullPath = resolveSafeStoragePath(this.baseDir, bucket, storagePath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath);
  }
  async deleteObject(bucket, storagePath) {
    const fullPath = resolveSafeStoragePath(this.baseDir, bucket, storagePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  }
};
var SupabasePrivateStorageService = class {
  constructor(client) {
    this.client = client;
  }
  async uploadObject(bucket, storagePath, buffer, contentType) {
    const { error } = await this.client.storage.from(bucket).upload(storagePath, buffer, {
      contentType,
      upsert: false
    });
    if (error) {
      throw new Error(`Supabase Storage upload failed: ${error.message}`);
    }
  }
  async getSignedUrl(bucket, storagePath, ttlSeconds = 3600) {
    const { data, error } = await this.client.storage.from(bucket).createSignedUrl(storagePath, ttlSeconds);
    if (error || !data?.signedUrl) {
      throw new Error(`Failed to generate signed URL: ${error?.message ?? "unknown error"}`);
    }
    return data.signedUrl;
  }
  async readLocalObject() {
    return null;
  }
  async deleteObject(bucket, storagePath) {
    const { error } = await this.client.storage.from(bucket).remove([storagePath]);
    if (error) {
      throw new Error(`Supabase Storage delete failed: ${error.message}`);
    }
  }
};

// server/db/memoryAdapter.ts
import crypto3 from "node:crypto";

// server/firebaseAuth.ts
import crypto2 from "node:crypto";
var GOOGLE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
var certCache = null;
function getConfiguredFirebaseProjectId() {
  const id = (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "").trim();
  return id || null;
}
async function fetchGooglePublicCerts() {
  const now = Date.now();
  if (certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public verification certificates (HTTP ${res.status}).`);
  }
  const certs = await res.json();
  const cacheControl = res.headers.get("cache-control") || "";
  const match = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = match ? Number(match[1]) : 3600;
  certCache = {
    certs,
    expiresAt: now + Math.max(60, maxAgeSec) * 1e3
  };
  return certs;
}
function decodeBase64UrlJson(segment) {
  const raw = Buffer.from(segment, "base64url").toString("utf8");
  return JSON.parse(raw);
}
async function verifyFirebaseIdToken(idToken, expectedProjectId) {
  const projectId = (expectedProjectId || getConfiguredFirebaseProjectId() || "").trim();
  if (!projectId) {
    throw new Error(
      "Firebase Project ID is not configured on the server (set FIREBASE_PROJECT_ID or VITE_FIREBASE_PROJECT_ID)."
    );
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed Firebase ID token.");
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported Firebase token signing algorithm.");
  }
  const certs = await fetchGooglePublicCerts();
  const pemCert = certs[header.kid];
  if (!pemCert) {
    throw new Error("Firebase token signing key not recognized.");
  }
  const verifier = crypto2.createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signatureBuf = Buffer.from(signatureB64, "base64url");
  const validSig = verifier.verify(pemCert, signatureBuf);
  if (!validSig) {
    throw new Error("Firebase ID token signature verification failed.");
  }
  const payload = decodeBase64UrlJson(payloadB64);
  const nowSec = Math.floor(Date.now() / 1e3);
  if (payload.aud !== projectId) {
    throw new Error("Firebase token audience does not match this project.");
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error("Firebase token issuer is invalid.");
  }
  if (!payload.sub || typeof payload.sub !== "string") {
    throw new Error("Firebase token is missing user subject (uid).");
  }
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error("Firebase ID token has expired. Please sign in again.");
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error("Firebase ID token issued-at timestamp is invalid.");
  }
  return {
    uid: payload.sub,
    email: payload.email ? payload.email.trim().toLowerCase() : null,
    emailVerified: Boolean(payload.email_verified),
    name: payload.name ? payload.name.trim() : null
  };
}

// server/db/memoryAdapter.ts
var DEFAULT_SUBJECTS = [
  { name: "English", short_name: "English", code: "ENG", sort_order: 1 },
  {
    name: "EVS / TWAU \u2014 The World Around Us",
    short_name: "EVS / TWAU",
    code: "EVS",
    sort_order: 2
  },
  { name: "Hindi", short_name: "Hindi", code: "HIN", sort_order: 3 },
  { name: "Mathematics", short_name: "Mathematics", code: "MAT", sort_order: 4 },
  { name: "Computer", short_name: "Computer", code: "CMP", sort_order: 5 },
  { name: "Music", short_name: "Music", code: "MUS", sort_order: 6 }
];
var InMemoryClassworkRepository = class {
  constructor(storage, missingEnvVars, options) {
    this.students = /* @__PURE__ */ new Map();
    this.subjects = /* @__PURE__ */ new Map();
    this.tasks = /* @__PURE__ */ new Map();
    this.submissions = /* @__PURE__ */ new Map();
    this.submissionPages = /* @__PURE__ */ new Map();
    this.notebookSelections = /* @__PURE__ */ new Map();
    this.versionHistory = [];
    this.reports = /* @__PURE__ */ new Map();
    this.pdfArchives = /* @__PURE__ */ new Map();
    this.auditLogs = [];
    this.storage = storage;
    this.missingEnvVars = missingEnvVars;
    this.supabaseSchemaPending = Boolean(options?.supabaseSchemaPending);
    this.supabaseSchemaMessage = options?.supabaseSchemaMessage ?? null;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const classId = "class-5e-root";
    const inviteCode = process.env.CLASS_INVITE_CODE?.trim() || "KVS5E-NX26";
    this.classRecord = {
      id: classId,
      name: "Class 5E",
      description: "KV New Cantt, Prayagraj (1st Shift) \u2014 Student-Made Class 5E Digital Notebook Archive (Not an official KVS portal)",
      invite_code: inviteCode,
      academic_year: "2026-27",
      timezone: "Asia/Kolkata",
      created_at: now,
      updated_at: now
    };
    for (const s of DEFAULT_SUBJECTS) {
      const subjectId = `subj-${s.code.toLowerCase()}`;
      this.subjects.set(subjectId, {
        id: subjectId,
        class_id: classId,
        name: s.name,
        short_name: s.short_name,
        code: s.code,
        sort_order: s.sort_order,
        is_active: true
      });
    }
    this.syncEnvOwnerIfConfigured();
  }
  syncEnvOwnerIfConfigured() {
    const ownerEmail = (process.env.OWNER_EMAIL?.trim() || "classwork.admin@gmail.com").toLowerCase();
    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD?.trim() || "n7905752147#na";
    const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || "Nishant singh";
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const existingOwner = Array.from(this.students.values()).find((s) => s.role === "owner");
    if (!existingOwner) {
      const ownerId = "owner-nishant-singh";
      this.students.set(ownerId, {
        id: ownerId,
        class_id: this.classRecord.id,
        display_name: displayName,
        roll_number: "OWNER",
        email: ownerEmail,
        password_hash: hashPassword(ownerPassword),
        role: "owner",
        status: "approved",
        created_at: now,
        updated_at: now
      });
    } else {
      existingOwner.display_name = displayName;
      existingOwner.email = ownerEmail;
      existingOwner.password_hash = hashPassword(ownerPassword);
      existingOwner.updated_at = now;
    }
  }
  logAudit(actorId, action, entityType, entityId, previousValue, newValue, note) {
    const actor = this.students.get(actorId);
    this.auditLogs.unshift({
      id: crypto3.randomUUID(),
      actor_id: actorId,
      actor_name: actor?.display_name || "System",
      actor_role: actor?.role || "student",
      action,
      entity_type: entityType,
      entity_id: entityId,
      previous_value: previousValue,
      new_value: newValue,
      note: note ?? null,
      created_at: (/* @__PURE__ */ new Date()).toISOString()
    });
    if (this.auditLogs.length > 500) {
      this.auditLogs.length = 500;
    }
  }
  async getInfrastructureStatus() {
    const firebaseProjectId = getConfiguredFirebaseProjectId();
    return {
      mode: "local_sqlite",
      supabaseConfigured: false,
      supabaseSchemaPending: this.supabaseSchemaPending,
      supabaseSchemaMessage: this.supabaseSchemaMessage,
      firebaseConfigured: Boolean(firebaseProjectId),
      firebaseProjectId,
      missingEnvVars: this.missingEnvVars,
      ownerBootstrapped: await this.hasOwnerAccount(),
      timezone: "Asia/Kolkata"
    };
  }
  async getClassRecord() {
    return { ...this.classRecord };
  }
  async updateClassSettings(actorId, updates) {
    const prev = { ...this.classRecord };
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (updates.name?.trim()) this.classRecord.name = updates.name.trim();
    if (updates.description !== void 0) this.classRecord.description = updates.description;
    if (updates.academic_year?.trim()) this.classRecord.academic_year = updates.academic_year.trim();
    if (updates.invite_code?.trim()) this.classRecord.invite_code = updates.invite_code.trim();
    this.classRecord.updated_at = now;
    this.logAudit(
      actorId,
      "class_settings_updated",
      "classes",
      prev.id,
      { description: prev.description, academic_year: prev.academic_year },
      { description: this.classRecord.description, academic_year: this.classRecord.academic_year }
    );
    return { ...this.classRecord };
  }
  async hasOwnerAccount() {
    return Array.from(this.students.values()).some((s) => s.role === "owner");
  }
  async bootstrapOwner(input) {
    if (await this.hasOwnerAccount()) {
      throw new Error("Platform owner account is already configured. Please sign in with your owner email and password.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const ownerId = crypto3.randomUUID();
    const normalizedEmail = input.email.trim().toLowerCase();
    if (input.inviteCode.trim()) {
      this.classRecord.invite_code = input.inviteCode.trim();
    }
    const owner = {
      id: ownerId,
      class_id: this.classRecord.id,
      display_name: input.displayName.trim() || "Nishant singh",
      roll_number: "OWNER",
      email: normalizedEmail,
      password_hash: hashPassword(input.password),
      role: "owner",
      status: "approved",
      created_at: now,
      updated_at: now
    };
    this.students.set(ownerId, owner);
    const { password_hash: _, firebase_uid: __, ...safe } = owner;
    return safe;
  }
  async registerStudent(input) {
    if (this.classRecord.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error("Invalid class invite code. Ask the Class 5 archive owner for the current code.");
    }
    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === "OWNER") {
      throw new Error('Roll number "OWNER" is reserved.');
    }
    const existingRoll = Array.from(this.students.values()).find(
      (s) => s.roll_number.toUpperCase() === normalizedRoll
    );
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5.`);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const studentId = crypto3.randomUUID();
    const student = {
      id: studentId,
      class_id: this.classRecord.id,
      display_name: input.displayName.trim(),
      roll_number: normalizedRoll,
      email: null,
      password_hash: hashPassword(input.password),
      role: "student",
      status: "pending",
      created_at: now,
      updated_at: now
    };
    this.students.set(studentId, student);
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }
  async authenticateUser(identifier, password) {
    const trimmed = identifier.trim();
    const lower = trimmed.toLowerCase();
    const upper = trimmed.toUpperCase();
    const student = Array.from(this.students.values()).find(
      (s) => s.email && s.email.toLowerCase() === lower || s.roll_number.toUpperCase() === upper
    );
    if (!student) return null;
    if (!verifyPassword(password, student.password_hash)) return null;
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }
  async changePassword(userId, currentPassword, newPassword) {
    const student = this.students.get(userId);
    if (!student) throw new Error("Account not found.");
    if (!verifyPassword(currentPassword, student.password_hash)) {
      throw new Error("Current password is incorrect.");
    }
    const minLength = student.role === "owner" ? 8 : 6;
    if (newPassword.length < minLength) {
      throw new Error(`New password must be at least ${minLength} characters long.`);
    }
    student.password_hash = hashPassword(newPassword);
    student.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    this.logAudit(userId, "password_changed", "students", userId, null, { role: student.role });
  }
  async findOrLinkFirebaseUser(input) {
    const byUid = Array.from(this.students.values()).find((s) => s.firebase_uid === input.firebaseUid);
    if (byUid) {
      const { password_hash: _, firebase_uid: __, ...safe } = byUid;
      return safe;
    }
    const normalizedEmail = input.email?.trim().toLowerCase();
    if (normalizedEmail) {
      const byEmail = Array.from(this.students.values()).find(
        (s) => s.email && s.email.toLowerCase() === normalizedEmail
      );
      if (byEmail) {
        byEmail.firebase_uid = input.firebaseUid;
        byEmail.updated_at = (/* @__PURE__ */ new Date()).toISOString();
        const { password_hash: _, firebase_uid: __, ...safe } = byEmail;
        return safe;
      }
    }
    return null;
  }
  async registerFirebaseStudent(input) {
    if (this.classRecord.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error("Invalid Class 5E invite code. Ask the Sangrah owner for the current code.");
    }
    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === "OWNER") throw new Error('Roll number "OWNER" is reserved.');
    const existingRoll = Array.from(this.students.values()).find(
      (s) => s.roll_number.toUpperCase() === normalizedRoll
    );
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5E.`);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const studentId = crypto3.randomUUID();
    const student = {
      id: studentId,
      firebase_uid: input.firebaseUid,
      class_id: this.classRecord.id,
      display_name: input.displayName.trim(),
      roll_number: normalizedRoll,
      email: input.email?.trim().toLowerCase() || null,
      password_hash: hashPassword(crypto3.randomBytes(24).toString("hex")),
      role: "student",
      status: "pending",
      created_at: now,
      updated_at: now
    };
    this.students.set(studentId, student);
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }
  async getStudentById(id) {
    const student = this.students.get(id);
    if (!student) return null;
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }
  async listStudents() {
    return Array.from(this.students.values()).sort((a, b) => {
      if (a.role === "owner") return -1;
      if (b.role === "owner") return 1;
      return a.roll_number.localeCompare(b.roll_number);
    }).map(({ password_hash: _, firebase_uid: __, ...safe }) => safe);
  }
  async updateStudentByOwner(actorId, studentId, updates) {
    const student = this.students.get(studentId);
    if (!student) throw new Error("Student not found");
    if (student.role === "owner" && updates.status && updates.status !== "approved") {
      throw new Error("The sole owner account cannot be suspended.");
    }
    if (updates.display_name?.trim()) student.display_name = updates.display_name.trim();
    if (updates.roll_number?.trim()) student.roll_number = updates.roll_number.trim().toUpperCase();
    if (updates.status && student.role !== "owner") student.status = updates.status;
    student.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    this.logAudit(actorId, `student_${student.status}`, "students", studentId, null, safe);
    return safe;
  }
  async listSubjects() {
    return Array.from(this.subjects.values()).sort((a, b) => a.sort_order - b.sort_order);
  }
  async updateSubjectByOwner(actorId, subjectId, updates) {
    const subj = this.subjects.get(subjectId);
    if (!subj) throw new Error("Subject not found");
    if (updates.name?.trim()) subj.name = updates.name.trim();
    if (updates.short_name?.trim()) subj.short_name = updates.short_name.trim();
    if (updates.is_active !== void 0) subj.is_active = updates.is_active;
    this.logAudit(actorId, "subject_updated", "subjects", subjectId, null, { ...subj });
    return { ...subj };
  }
  async getDashboardSummary(selectedDate, isOwner) {
    const todayIst = getTodayIstDate();
    const subjects = await this.listSubjects();
    const allTasks = Array.from(this.tasks.values()).filter((t) => !t.merged_into_task_id);
    const subjectStats = subjects.map((s) => {
      const subjTasks = allTasks.filter((t) => t.subject_id === s.id);
      const dateTaskCount = subjTasks.filter((t) => t.academic_date === selectedDate).length;
      const totalTaskCount = subjTasks.length;
      const finalisedTaskCount = subjTasks.filter((t) => t.status === "finalised").length;
      return {
        ...s,
        dateTaskCount,
        totalTaskCount,
        finalisedTaskCount,
        missingPagesCount: 0
      };
    });
    const todayTasks = allTasks.filter((t) => t.academic_date === selectedDate).length;
    const pendingReview = allTasks.filter((t) => t.status !== "finalised").length;
    const openReports = Array.from(this.reports.values()).filter((r) => r.status === "open").length;
    const pendingStudents = Array.from(this.students.values()).filter((s) => s.status === "pending").length;
    const latestSubmissions = (await this.listSubmissions({ includeHidden: isOwner }, isOwner)).slice(0, 6);
    const recentPdfs = (await this.listPdfArchives(isOwner)).slice(0, 5);
    return {
      selectedDate,
      todayIst,
      subjects: subjectStats,
      todayTaskCount: todayTasks,
      pendingReviewCount: pendingReview,
      missingNotebookPagesCount: 0,
      openReportsCount: openReports,
      pendingStudentsCount: pendingStudents,
      latestSubmissions,
      recentPdfs,
      recentDates: []
    };
  }
  async listTasks(filters, isOwner) {
    let list = Array.from(this.tasks.values());
    if (!filters.includeMerged) {
      list = list.filter((t) => !t.merged_into_task_id);
    }
    if (filters.subjectId) {
      list = list.filter((t) => t.subject_id === filters.subjectId);
    }
    if (filters.academicDate) {
      list = list.filter((t) => t.academic_date === filters.academicDate);
    }
    if (filters.dateFrom) {
      list = list.filter((t) => t.academic_date >= filters.dateFrom);
    }
    if (filters.dateTo) {
      list = list.filter((t) => t.academic_date <= filters.dateTo);
    }
    if (filters.status) {
      list = list.filter((t) => t.status === filters.status);
    }
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      list = list.filter(
        (t) => t.title.toLowerCase().includes(q) || t.chapter && t.chapter.toLowerCase().includes(q) || t.exercise && t.exercise.toLowerCase().includes(q)
      );
    }
    return list.sort((a, b) => b.academic_date.localeCompare(a.academic_date));
  }
  async getTaskDetail(taskId, isOwner) {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    const selections = Array.from(this.notebookSelections.values()).filter((s) => s.task_id === taskId);
    const submissions = Array.from(this.submissions.values()).filter((s) => s.task_id === taskId);
    return {
      ...task,
      selections,
      submissions
    };
  }
  async createTask(input) {
    const taskId = crypto3.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const subj = this.subjects.get(input.subjectId);
    const creator = this.students.get(input.createdBy);
    const task = {
      id: taskId,
      class_id: input.classId,
      subject_id: input.subjectId,
      subject_name: subj?.name || "Subject",
      subject_short_name: subj?.short_name || "Subj",
      subject_code: subj?.code || "SUB",
      academic_date: input.academicDate,
      title: input.title.trim(),
      chapter: input.chapter?.trim() || null,
      exercise: input.exercise?.trim() || null,
      page_numbers: input.pageNumbers?.trim() || null,
      question_numbers: input.questionNumbers?.trim() || null,
      instructions: input.instructions?.trim() || null,
      status: "awaiting_review",
      expected_page_count: input.expectedPageCount || 1,
      created_by: input.createdBy,
      created_by_name: creator?.display_name || "Student",
      finalised_by: null,
      finalised_at: null,
      merged_into_task_id: null,
      created_at: now,
      updated_at: now,
      submission_count: 0,
      total_pages_uploaded: 0,
      selected_pages_count: 0,
      missing_pages_count: 0
    };
    this.tasks.set(taskId, task);
    for (let slot = 1; slot <= task.expected_page_count; slot++) {
      const slotId = crypto3.randomUUID();
      this.notebookSelections.set(slotId, {
        id: slotId,
        task_id: taskId,
        slot_number: slot,
        selected_submission_page_id: null,
        rotation_override: 0,
        slot_status: "awaiting_review",
        include_in_compilation: true,
        selected_by: null,
        selected_by_name: null,
        note: null,
        updated_at: now,
        alternatives: [],
        version_history: []
      });
    }
    return task;
  }
  async updateTaskByOwner(actorId, taskId, updates) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error("Task not found");
    if (updates.title?.trim()) task.title = updates.title.trim();
    if (updates.academic_date) task.academic_date = updates.academic_date;
    if (updates.chapter !== void 0) task.chapter = updates.chapter?.trim() || null;
    if (updates.exercise !== void 0) task.exercise = updates.exercise?.trim() || null;
    if (updates.page_numbers !== void 0) task.page_numbers = updates.page_numbers?.trim() || null;
    if (updates.question_numbers !== void 0) task.question_numbers = updates.question_numbers?.trim() || null;
    if (updates.instructions !== void 0) task.instructions = updates.instructions?.trim() || null;
    if (updates.subject_id) {
      const subj = this.subjects.get(updates.subject_id);
      if (subj) {
        task.subject_id = subj.id;
        task.subject_name = subj.name;
        task.subject_short_name = subj.short_name;
        task.subject_code = subj.code;
      }
    }
    task.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    return { ...task };
  }
  async mergeTasksByOwner(actorId, sourceTaskId, targetTaskId, reason) {
    const source = this.tasks.get(sourceTaskId);
    const target = this.tasks.get(targetTaskId);
    if (!source || !target) throw new Error("Source or target task not found");
    source.merged_into_task_id = targetTaskId;
    source.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    for (const sub of this.submissions.values()) {
      if (sub.task_id === sourceTaskId) {
        sub.task_id = targetTaskId;
      }
    }
    target.submission_count = Array.from(this.submissions.values()).filter(
      (s) => s.task_id === targetTaskId
    ).length;
    target.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    this.logAudit(actorId, "task_merged", "tasks", targetTaskId, { sourceTaskId }, { targetTaskId }, reason);
    return { ...target };
  }
  async finaliseTaskByOwner(actorId, taskId, finalised) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error("Task not found");
    task.status = finalised ? "finalised" : "awaiting_review";
    task.finalised_by = finalised ? actorId : null;
    task.finalised_at = finalised ? (/* @__PURE__ */ new Date()).toISOString() : null;
    task.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    return { ...task };
  }
  async createSubmission(input) {
    const subId = crypto3.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const contributor = this.students.get(input.contributorId);
    const task = this.tasks.get(input.taskId);
    const submission = {
      id: subId,
      task_id: input.taskId,
      contributor_id: input.contributorId,
      contributor_name: contributor?.display_name || "Student",
      contributor_roll: contributor?.roll_number || "",
      academic_date: input.academicDate,
      notes: input.notes?.trim() || null,
      confirmation_checked: true,
      is_hidden: false,
      hidden_reason: null,
      submitted_at: now,
      pages: []
    };
    const pages = [];
    for (const p of input.pages) {
      const pageId = crypto3.randomUUID();
      const signedUrl = await this.storage.getSignedUrl("notebook-pages", p.storagePath, 3600);
      const pageRecord = {
        id: pageId,
        submission_id: subId,
        page_number: p.pageNumber,
        storage_bucket: "notebook-pages",
        storage_path: p.storagePath,
        original_filename: p.originalFilename,
        mime_type: p.mimeType,
        file_size_bytes: p.fileSizeBytes,
        width: p.width,
        height: p.height,
        rotation: p.rotation,
        created_at: now,
        signed_url: signedUrl
      };
      this.submissionPages.set(pageId, pageRecord);
      pages.push(pageRecord);
    }
    submission.pages = pages;
    this.submissions.set(subId, submission);
    if (task) {
      task.submission_count = (task.submission_count || 0) + 1;
      task.total_pages_uploaded = (task.total_pages_uploaded || 0) + pages.length;
      task.updated_at = now;
      for (const p of pages) {
        const slot = Array.from(this.notebookSelections.values()).find(
          (s) => s.task_id === task.id && s.slot_number === p.page_number && !s.selected_submission_page_id
        );
        if (slot) {
          slot.selected_submission_page_id = p.id;
          slot.slot_status = "awaiting_review";
          slot.selected_page = { ...p };
          slot.updated_at = now;
        }
      }
    }
    return submission;
  }
  async listSubmissions(filters, isOwner) {
    let list = Array.from(this.submissions.values());
    if (!isOwner || !filters.includeHidden) {
      list = list.filter((s) => !s.is_hidden);
    }
    if (filters.contributorId) {
      list = list.filter((s) => s.contributor_id === filters.contributorId);
    }
    if (filters.academicDate) {
      list = list.filter((s) => s.academic_date === filters.academicDate);
    }
    return list.sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
  }
  async moderateSubmissionByOwner(actorId, submissionId, updates) {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error("Submission not found");
    sub.is_hidden = updates.is_hidden;
    sub.hidden_reason = updates.hidden_reason?.trim() || null;
    return { ...sub };
  }
  async deleteSubmissionByOwner(actorId, submissionId, reason) {
    const sub = this.submissions.get(submissionId);
    if (!sub) return;
    for (const p of sub.pages || []) {
      this.submissionPages.delete(p.id);
      await this.storage.deleteObject("notebook-pages", p.storage_path).catch(() => {
      });
    }
    this.submissions.delete(submissionId);
    this.logAudit(actorId, "submission_deleted", "submissions", submissionId, null, null, reason);
  }
  async selectNotebookPage(actorId, actorRole, taskId, slotNumber, input) {
    let slot = Array.from(this.notebookSelections.values()).find(
      (s) => s.task_id === taskId && s.slot_number === slotNumber
    );
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (!slot) {
      const slotId = crypto3.randomUUID();
      slot = {
        id: slotId,
        task_id: taskId,
        slot_number: slotNumber,
        selected_submission_page_id: input.submissionPageId ?? null,
        rotation_override: input.rotationOverride || 0,
        slot_status: input.slotStatus || "selected",
        include_in_compilation: input.includeInCompilation !== void 0 ? input.includeInCompilation : true,
        selected_by: actorId,
        selected_by_name: this.students.get(actorId)?.display_name || "Member",
        note: input.note?.trim() || null,
        updated_at: now,
        alternatives: [],
        version_history: []
      };
      this.notebookSelections.set(slotId, slot);
    } else {
      if (input.submissionPageId !== void 0) slot.selected_submission_page_id = input.submissionPageId;
      if (input.rotationOverride !== void 0) slot.rotation_override = input.rotationOverride;
      if (input.slotStatus) slot.slot_status = input.slotStatus;
      if (input.includeInCompilation !== void 0) slot.include_in_compilation = input.includeInCompilation;
      if (input.note !== void 0) slot.note = input.note?.trim() || null;
      slot.selected_by = actorId;
      slot.selected_by_name = this.students.get(actorId)?.display_name || "Member";
      slot.updated_at = now;
    }
    if (slot.selected_submission_page_id) {
      const page = this.submissionPages.get(slot.selected_submission_page_id);
      if (page) {
        slot.selected_page = { ...page };
      }
    } else {
      slot.selected_page = null;
    }
    return { ...slot };
  }
  async addNotebookSlot(actorId, taskId, note) {
    const existing = Array.from(this.notebookSelections.values()).filter((s) => s.task_id === taskId);
    const maxSlot = existing.reduce((max, s) => Math.max(max, s.slot_number), 0);
    const nextSlot = maxSlot + 1;
    const slotId = crypto3.randomUUID();
    const slot = {
      id: slotId,
      task_id: taskId,
      slot_number: nextSlot,
      selected_submission_page_id: null,
      rotation_override: 0,
      slot_status: "awaiting_review",
      include_in_compilation: true,
      selected_by: actorId,
      selected_by_name: this.students.get(actorId)?.display_name || "Owner",
      note: note?.trim() || null,
      updated_at: (/* @__PURE__ */ new Date()).toISOString(),
      alternatives: [],
      version_history: []
    };
    this.notebookSelections.set(slotId, slot);
    return slot;
  }
  async reorderNotebookSlots(actorId, taskId, orderedSelectionIds) {
    const result = [];
    let idx = 1;
    for (const id of orderedSelectionIds) {
      const slot = this.notebookSelections.get(id);
      if (slot && slot.task_id === taskId) {
        slot.slot_number = idx++;
        slot.updated_at = (/* @__PURE__ */ new Date()).toISOString();
        result.push({ ...slot });
      }
    }
    return result;
  }
  async restorePageVersion(actorId, versionHistoryId, reason) {
    const history = this.versionHistory.find((h) => h.id === versionHistoryId);
    if (!history) throw new Error("Version history record not found");
    return this.selectNotebookPage(actorId, "owner", history.task_id, history.slot_number, {
      submissionPageId: history.previous_submission_page_id,
      rotationOverride: history.previous_rotation,
      actionType: "restore",
      reason: reason || "Restored previous version"
    });
  }
  async createReport(input) {
    const reportId = crypto3.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const reporter = this.students.get(input.reportedBy);
    const task = this.tasks.get(input.taskId);
    const report = {
      id: reportId,
      task_id: input.taskId,
      task_title: task?.title || "Class 5 Task",
      subject_name: task?.subject_name || "Subject",
      submission_id: input.submissionId,
      submission_page_id: input.submissionPageId ?? null,
      reported_by: input.reportedBy,
      reported_by_name: reporter?.display_name || "Student",
      reason_category: input.reasonCategory,
      details: input.details.trim(),
      status: "open",
      owner_note: null,
      reviewed_by: null,
      reviewed_at: null,
      created_at: now
    };
    this.reports.set(reportId, report);
    return report;
  }
  async listReports(requesterId, isOwner) {
    let list = Array.from(this.reports.values());
    if (!isOwner) {
      list = list.filter((r) => r.reported_by === requesterId);
    }
    return list.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async reviewReportByOwner(actorId, reportId, updates) {
    const report = this.reports.get(reportId);
    if (!report) throw new Error("Report not found");
    report.status = updates.status;
    report.owner_note = updates.owner_note?.trim() || null;
    report.reviewed_by = actorId;
    report.reviewed_at = (/* @__PURE__ */ new Date()).toISOString();
    return { ...report };
  }
  async buildPdfCompilationPayload(params) {
    const subject = params.subjectId ? this.subjects.get(params.subjectId) || null : null;
    const nowIst = formatIstTimestamp((/* @__PURE__ */ new Date()).toISOString());
    return {
      pdfType: params.pdfType,
      title: subject ? `${subject.name} Notebook` : "Class 5 Daily Notebook",
      className: this.classRecord.name,
      academicDate: params.academicDate || null,
      subjectName: subject?.name || null,
      nextVersionNumber: 1,
      generatedAtIst: nowIst,
      entries: [],
      warnings: [],
      totalSelectedPages: 0,
      totalMissingPages: 0
    };
  }
  async savePublishedPdfArchive(input) {
    const id = crypto3.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const storagePath = `pdf-archives/class5/${id}.pdf`;
    await this.storage.uploadObject("pdf-archives", storagePath, input.pdfBuffer, "application/pdf");
    const downloadUrl = await this.storage.getSignedUrl("pdf-archives", storagePath, 86400);
    const archive = {
      id,
      class_id: this.classRecord.id,
      pdf_type: input.pdfType,
      subject_id: input.subjectId ?? null,
      academic_date: input.academicDate ?? null,
      title: input.title,
      version_number: 1,
      status: "published",
      storage_bucket: "pdf-archives",
      storage_path: storagePath,
      file_size_bytes: input.pdfBuffer.length,
      page_count: input.pageCount,
      task_count: input.taskCount,
      missing_pages_count: input.missingPagesCount,
      generation_warnings: input.generationWarnings,
      generated_by: input.actorId,
      generated_by_name: this.students.get(input.actorId)?.display_name || "Owner",
      signed_url: downloadUrl,
      published_at: now,
      created_at: now
    };
    this.pdfArchives.set(id, archive);
    return archive;
  }
  async listPdfArchives(isOwner) {
    let list = Array.from(this.pdfArchives.values());
    if (!isOwner) {
      list = list.filter((p) => p.status === "published");
    }
    return list.sort((a, b) => b.published_at.localeCompare(a.published_at));
  }
  async updatePdfArchiveStatus(actorId, archiveId, status) {
    const archive = this.pdfArchives.get(archiveId);
    if (!archive) throw new Error("PDF archive not found");
    archive.status = status;
    return { ...archive };
  }
  async listAuditLogs(limit = 120) {
    return this.auditLogs.slice(0, limit);
  }
};

// server/db/sqliteAdapter.ts
import crypto4 from "node:crypto";
import fs2 from "node:fs";
import { createRequire } from "node:module";
import path3 from "node:path";
var DatabaseSyncClass = null;
try {
  const req = createRequire(import.meta.url);
  const sqlite = req("node:sqlite");
  DatabaseSyncClass = sqlite.DatabaseSync;
} catch {
  DatabaseSyncClass = null;
}
function isSqliteSupported() {
  return typeof DatabaseSyncClass === "function";
}
var DEFAULT_SUBJECTS2 = [
  { name: "English", short_name: "English", code: "ENG", sort_order: 1 },
  {
    name: "EVS / TWAU \u2014 The World Around Us",
    short_name: "EVS / TWAU",
    code: "EVS",
    sort_order: 2
  },
  { name: "Hindi", short_name: "Hindi", code: "HIN", sort_order: 3 },
  { name: "Mathematics", short_name: "Mathematics", code: "MAT", sort_order: 4 },
  { name: "Computer", short_name: "Computer", code: "CMP", sort_order: 5 },
  { name: "Music", short_name: "Music", code: "MUS", sort_order: 6 }
];
var SqliteClassworkRepository = class _SqliteClassworkRepository {
  static resolveDefaultDbPath() {
    if (process.env.CLASSWORK_DB_PATH) return process.env.CLASSWORK_DB_PATH;
    if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      return path3.join("/tmp", ".classwork_data", "classwork.db");
    }
    try {
      const defaultDir = path3.resolve(process.cwd(), ".classwork_data");
      fs2.mkdirSync(defaultDir, { recursive: true });
      return path3.join(defaultDir, "classwork.db");
    } catch {
      return path3.join("/tmp", ".classwork_data", "classwork.db");
    }
  }
  constructor(storage, missingEnvVars, dbFilePath, options) {
    if (!DatabaseSyncClass) {
      throw new Error("Native SQLite is not supported in this Node.js runtime.");
    }
    this.storage = storage;
    this.missingEnvVars = missingEnvVars;
    this.supabaseSchemaPending = Boolean(options?.supabaseSchemaPending);
    this.supabaseSchemaMessage = options?.supabaseSchemaMessage ?? null;
    const resolvedDbPath = dbFilePath || _SqliteClassworkRepository.resolveDefaultDbPath();
    try {
      fs2.mkdirSync(path3.dirname(resolvedDbPath), { recursive: true });
      this.db = new DatabaseSyncClass(resolvedDbPath);
    } catch {
      this.db = new DatabaseSyncClass(":memory:");
    }
    try {
      this.db.exec("PRAGMA foreign_keys = ON;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
      if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
        this.db.exec("PRAGMA journal_mode = DELETE;");
      } else {
        this.db.exec("PRAGMA journal_mode = WAL;");
      }
    } catch {
    }
    this.initializeSchema();
    this.ensureSeedStructure();
    this.syncEnvOwnerIfConfigured();
  }
  initializeSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS classes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        invite_code TEXT NOT NULL,
        academic_year TEXT NOT NULL DEFAULT '2026-27',
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS students (
        id TEXT PRIMARY KEY,
        firebase_uid TEXT UNIQUE,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        display_name TEXT NOT NULL,
        roll_number TEXT NOT NULL,
        email TEXT UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('owner', 'student')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'suspended')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (class_id, roll_number)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_students_single_owner
        ON students (role) WHERE role = 'owner';

      CREATE TABLE IF NOT EXISTS subjects (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        short_name TEXT NOT NULL,
        code TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (class_id, code)
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
        academic_date TEXT NOT NULL,
        title TEXT NOT NULL,
        chapter TEXT,
        exercise TEXT,
        page_numbers TEXT,
        question_numbers TEXT,
        instructions TEXT,
        status TEXT NOT NULL DEFAULT 'awaiting_review'
          CHECK (status IN ('awaiting_review', 'in_progress', 'needs_attention', 'finalised')),
        expected_page_count INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        finalised_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        finalised_at TEXT,
        merged_into_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks (academic_date DESC);
      CREATE INDEX IF NOT EXISTS idx_tasks_subject ON tasks (subject_id, academic_date DESC);

      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        contributor_id TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        academic_date TEXT NOT NULL,
        notes TEXT,
        confirmation_checked INTEGER NOT NULL DEFAULT 1 CHECK (confirmation_checked = 1),
        is_hidden INTEGER NOT NULL DEFAULT 0,
        hidden_reason TEXT,
        submitted_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_submissions_task ON submissions (task_id, submitted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_submissions_contributor ON submissions (contributor_id, submitted_at DESC);

      CREATE TABLE IF NOT EXISTS submission_pages (
        id TEXT PRIMARY KEY,
        submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL,
        storage_bucket TEXT NOT NULL DEFAULT 'notebook-pages',
        storage_path TEXT NOT NULL UNIQUE,
        original_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        rotation INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (submission_id, page_number)
      );

      CREATE INDEX IF NOT EXISTS idx_submission_pages_sub ON submission_pages (submission_id, page_number);

      CREATE TABLE IF NOT EXISTS notebook_page_selections (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        slot_number INTEGER NOT NULL,
        selected_submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        rotation_override INTEGER NOT NULL DEFAULT 0,
        slot_status TEXT NOT NULL DEFAULT 'awaiting_review'
          CHECK (slot_status IN ('awaiting_review', 'available_alternatives', 'selected', 'needs_replacement', 'missing', 'finalised')),
        include_in_compilation INTEGER NOT NULL DEFAULT 1,
        selected_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        note TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (task_id, slot_number)
      );

      CREATE TABLE IF NOT EXISTS page_version_history (
        id TEXT PRIMARY KEY,
        selection_id TEXT NOT NULL REFERENCES notebook_page_selections(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        slot_number INTEGER NOT NULL,
        previous_submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        new_submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        previous_rotation INTEGER NOT NULL DEFAULT 0,
        new_rotation INTEGER NOT NULL DEFAULT 0,
        action_type TEXT NOT NULL,
        changed_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
        submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        reported_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        reason_category TEXT NOT NULL,
        details TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed')),
        owner_note TEXT,
        reviewed_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_pdf_archives (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        pdf_type TEXT NOT NULL CHECK (pdf_type IN ('daily_combined', 'subject_notebook', 'complete_class_notebook')),
        subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
        academic_date TEXT,
        title TEXT NOT NULL,
        version_number INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
        storage_bucket TEXT NOT NULL DEFAULT 'pdf-archives',
        storage_path TEXT NOT NULL UNIQUE,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        page_count INTEGER NOT NULL DEFAULT 0,
        task_count INTEGER NOT NULL DEFAULT 0,
        missing_pages_count INTEGER NOT NULL DEFAULT 0,
        generation_warnings TEXT NOT NULL DEFAULT '[]',
        generated_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        published_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        previous_value TEXT,
        new_value TEXT,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const cols = this.db.prepare("PRAGMA table_info(students)").all();
    if (!cols.some((c) => c.name === "firebase_uid")) {
      this.db.exec("ALTER TABLE students ADD COLUMN firebase_uid TEXT;");
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_students_firebase_uid ON students (firebase_uid);");
    }
  }
  ensureSeedStructure() {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let cls = this.db.prepare("SELECT id FROM classes LIMIT 1").get();
    if (!cls) {
      const classId = crypto4.randomUUID();
      const inviteCode = process.env.CLASS_INVITE_CODE?.trim() || "KVS5E-NX26";
      this.db.prepare(
        `INSERT INTO classes (id, name, description, invite_code, academic_year, timezone, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        classId,
        "Class 5E",
        "KV New Cantt, Prayagraj (1st Shift) \u2014 Student-Made Class 5E Digital Notebook Archive (Not an official KVS portal)",
        inviteCode,
        "2026-27",
        "Asia/Kolkata",
        now,
        now
      );
      cls = { id: classId };
    }
    const insertSubject = this.db.prepare(
      `INSERT OR IGNORE INTO subjects (id, class_id, name, short_name, code, sort_order, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    );
    for (const s of DEFAULT_SUBJECTS2) {
      insertSubject.run(crypto4.randomUUID(), cls.id, s.name, s.short_name, s.code, s.sort_order, now);
    }
  }
  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM app_meta WHERE key = ?").get(key);
    return row ? String(row.value) : null;
  }
  setMeta(key, value) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    this.db.prepare(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(key, value, now);
  }
  syncEnvOwnerIfConfigured() {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const cls = this.db.prepare("SELECT id, name, invite_code FROM classes LIMIT 1").get();
    if (!cls) return;
    const configuredInvite = process.env.CLASS_INVITE_CODE?.trim() || "KVS5E-NX26";
    if (cls.name !== "Class 5E" || process.env.CLASS_INVITE_CODE?.trim() && cls.invite_code !== configuredInvite) {
      this.db.prepare("UPDATE classes SET name = ?, invite_code = ?, updated_at = ? WHERE id = ?").run("Class 5E", configuredInvite, now, cls.id);
    }
    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD?.trim();
    if (!ownerPassword) return;
    const ownerEmail = (process.env.OWNER_EMAIL?.trim() || "classwork.admin@gmail.com").toLowerCase();
    const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || "Nishant singh";
    const envDigest = crypto4.createHash("sha256").update(`${ownerEmail}:${ownerPassword}`).digest("hex");
    const savedDigest = this.getMeta("owner_env_secret_digest");
    const existingOwner = this.db.prepare("SELECT id, email, display_name FROM students WHERE role = 'owner' LIMIT 1").get();
    if (!existingOwner) {
      const existingByEmail = this.db.prepare("SELECT id FROM students WHERE LOWER(COALESCE(email, '')) = ? LIMIT 1").get(ownerEmail);
      if (existingByEmail) {
        this.db.prepare(
          `UPDATE students
             SET display_name = ?, roll_number = 'OWNER', email = ?, password_hash = ?, role = 'owner', status = 'approved', updated_at = ?
             WHERE id = ?`
        ).run(displayName, ownerEmail, hashPassword(ownerPassword), now, existingByEmail.id);
      } else {
        const ownerId = crypto4.randomUUID();
        this.db.prepare(
          `INSERT INTO students (id, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
             VALUES (?, ?, ?, 'OWNER', ?, ?, 'owner', 'approved', ?, ?)`
        ).run(ownerId, cls.id, displayName, ownerEmail, hashPassword(ownerPassword), now, now);
      }
      this.setMeta("owner_env_secret_digest", envDigest);
      return;
    }
    const emailChanged = (existingOwner.email || "").toLowerCase() !== ownerEmail;
    if (emailChanged) {
      this.db.prepare("UPDATE students SET email = NULL, updated_at = ? WHERE LOWER(COALESCE(email, '')) = ? AND id <> ?").run(now, ownerEmail, existingOwner.id);
    }
    if (savedDigest !== envDigest || emailChanged) {
      this.db.prepare(
        `UPDATE students
           SET display_name = ?, email = ?, roll_number = 'OWNER', status = 'approved', password_hash = ?, updated_at = ?
           WHERE id = ?`
      ).run(displayName, ownerEmail, hashPassword(ownerPassword), now, existingOwner.id);
      this.setMeta("owner_env_secret_digest", envDigest);
    } else if (existingOwner.display_name !== displayName) {
      this.db.prepare("UPDATE students SET display_name = ?, updated_at = ? WHERE id = ?").run(displayName, now, existingOwner.id);
    }
  }
  logAudit(actorId, action, entityType, entityId, previousValue, newValue, note) {
    this.db.prepare(
      `INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, previous_value, new_value, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto4.randomUUID(),
      actorId,
      action,
      entityType,
      entityId,
      previousValue ? JSON.stringify(previousValue) : null,
      newValue ? JSON.stringify(newValue) : null,
      note ?? null,
      (/* @__PURE__ */ new Date()).toISOString()
    );
  }
  mapStudent(row) {
    return {
      id: String(row.id),
      class_id: String(row.class_id),
      display_name: String(row.display_name),
      roll_number: String(row.roll_number),
      email: row.email ? String(row.email) : null,
      role: row.role,
      status: row.status,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at)
    };
  }
  async getInfrastructureStatus() {
    const firebaseProjectId = getConfiguredFirebaseProjectId();
    return {
      mode: "local_sqlite",
      supabaseConfigured: false,
      supabaseSchemaPending: this.supabaseSchemaPending,
      supabaseSchemaMessage: this.supabaseSchemaMessage,
      firebaseConfigured: Boolean(firebaseProjectId),
      firebaseProjectId,
      missingEnvVars: this.missingEnvVars,
      ownerBootstrapped: await this.hasOwnerAccount(),
      timezone: "Asia/Kolkata"
    };
  }
  async getClassRecord() {
    const row = this.db.prepare("SELECT * FROM classes LIMIT 1").get();
    return {
      id: String(row.id),
      name: String(row.name),
      description: row.description ? String(row.description) : null,
      invite_code: String(row.invite_code),
      academic_year: String(row.academic_year),
      timezone: String(row.timezone),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at)
    };
  }
  async updateClassSettings(actorId, updates) {
    const prev = await this.getClassRecord();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextDescription = updates.description !== void 0 ? updates.description : prev.description;
    const nextYear = updates.academic_year?.trim() || prev.academic_year;
    const nextInvite = updates.invite_code?.trim() || prev.invite_code;
    this.db.prepare(
      `UPDATE classes SET description = ?, academic_year = ?, invite_code = ?, updated_at = ? WHERE id = ?`
    ).run(nextDescription, nextYear, nextInvite, now, prev.id);
    const updated = await this.getClassRecord();
    this.logAudit(
      actorId,
      "class_settings_updated",
      "classes",
      prev.id,
      {
        description: prev.description,
        academic_year: prev.academic_year,
        invite_code_changed: prev.invite_code !== updated.invite_code
      },
      {
        description: updated.description,
        academic_year: updated.academic_year,
        invite_code_changed: prev.invite_code !== updated.invite_code
      }
    );
    return updated;
  }
  async hasOwnerAccount() {
    const row = this.db.prepare("SELECT id FROM students WHERE role = 'owner' LIMIT 1").get();
    return Boolean(row);
  }
  async bootstrapOwner(input) {
    if (await this.hasOwnerAccount()) {
      throw new Error("Platform owner account is already configured. Please sign in with your owner email and password.");
    }
    const cls = await this.getClassRecord();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const normalizedEmail = input.email.trim().toLowerCase();
    const normalizedInvite = input.inviteCode.trim() || "KVS5E-NX26";
    const displayName = input.displayName.trim() || "Nishant singh";
    this.db.prepare("UPDATE classes SET name = ?, invite_code = ?, updated_at = ? WHERE id = ?").run(
      "Class 5E",
      normalizedInvite,
      now,
      cls.id
    );
    const existingByEmail = this.db.prepare("SELECT id FROM students WHERE LOWER(COALESCE(email, '')) = ? LIMIT 1").get(normalizedEmail);
    let ownerId;
    if (existingByEmail) {
      ownerId = existingByEmail.id;
      this.db.prepare(
        `UPDATE students
           SET display_name = ?, roll_number = 'OWNER', email = ?, password_hash = ?, role = 'owner', status = 'approved', updated_at = ?
           WHERE id = ?`
      ).run(displayName, normalizedEmail, hashPassword(input.password), now, ownerId);
    } else {
      ownerId = crypto4.randomUUID();
      this.db.prepare(
        `INSERT INTO students (id, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
           VALUES (?, ?, ?, 'OWNER', ?, ?, 'owner', 'approved', ?, ?)`
      ).run(ownerId, cls.id, displayName, normalizedEmail, hashPassword(input.password), now, now);
    }
    this.logAudit(ownerId, "owner_bootstrapped", "students", ownerId, null, {
      display_name: displayName,
      email: normalizedEmail
    });
    const created = await this.getStudentById(ownerId);
    if (!created) throw new Error("Failed to retrieve bootstrapped owner");
    return created;
  }
  async registerStudent(input) {
    const cls = await this.getClassRecord();
    if (cls.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error("Invalid class invite code. Ask the Class 5 archive owner for the current code.");
    }
    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === "OWNER") {
      throw new Error('Roll number "OWNER" is reserved.');
    }
    const existingRoll = this.db.prepare("SELECT id FROM students WHERE class_id = ? AND UPPER(roll_number) = ?").get(cls.id, normalizedRoll);
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5.`);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const studentId = crypto4.randomUUID();
    this.db.prepare(
      `INSERT INTO students (id, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, 'student', 'pending', ?, ?)`
    ).run(
      studentId,
      cls.id,
      input.displayName.trim(),
      normalizedRoll,
      hashPassword(input.password),
      now,
      now
    );
    const created = await this.getStudentById(studentId);
    if (!created) throw new Error("Failed to create student account");
    return created;
  }
  async authenticateUser(identifier, password) {
    try {
      const trimmed = identifier.trim();
      const lower = trimmed.toLowerCase();
      const upper = trimmed.toUpperCase();
      const row = this.db.prepare(
        `SELECT * FROM students
           WHERE LOWER(COALESCE(email, '')) = ? OR UPPER(roll_number) = ?
           LIMIT 1`
      ).get(lower, upper);
      if (!row) return null;
      if (!verifyPassword(password, row.password_hash)) {
        return null;
      }
      return this.mapStudent(row);
    } catch (err) {
      console.error("[Sangrah SQLite authenticateUser Error]:", err);
      return null;
    }
  }
  async changePassword(userId, currentPassword, newPassword) {
    const row = this.db.prepare("SELECT id, role, password_hash FROM students WHERE id = ? LIMIT 1").get(userId);
    if (!row) throw new Error("Account not found.");
    if (!verifyPassword(currentPassword, row.password_hash)) {
      throw new Error("Current password is incorrect.");
    }
    const minLength = row.role === "owner" ? 8 : 6;
    if (newPassword.length < minLength) {
      throw new Error(`New password must be at least ${minLength} characters long.`);
    }
    this.db.prepare("UPDATE students SET password_hash = ?, updated_at = ? WHERE id = ?").run(hashPassword(newPassword), (/* @__PURE__ */ new Date()).toISOString(), userId);
    this.logAudit(userId, "password_changed", "students", userId, null, { role: row.role });
  }
  async findOrLinkFirebaseUser(input) {
    const byUid = this.db.prepare("SELECT * FROM students WHERE firebase_uid = ? LIMIT 1").get(input.firebaseUid);
    if (byUid) return this.mapStudent(byUid);
    const normalizedEmail = input.email?.trim().toLowerCase() || null;
    if (normalizedEmail) {
      const byEmail = this.db.prepare("SELECT * FROM students WHERE LOWER(COALESCE(email, '')) = ? LIMIT 1").get(normalizedEmail);
      if (byEmail) {
        this.db.prepare("UPDATE students SET firebase_uid = ?, updated_at = ? WHERE id = ?").run(input.firebaseUid, (/* @__PURE__ */ new Date()).toISOString(), String(byEmail.id));
        return this.mapStudent(byEmail);
      }
      const envOwnerEmail = process.env.OWNER_EMAIL?.trim().toLowerCase();
      if (envOwnerEmail && normalizedEmail === envOwnerEmail && !await this.hasOwnerAccount()) {
        const cls = await this.getClassRecord();
        const now = (/* @__PURE__ */ new Date()).toISOString();
        const ownerId = crypto4.randomUUID();
        const ownerName = process.env.OWNER_DISPLAY_NAME?.trim() || input.name?.trim() || "Sangrah Owner";
        this.db.prepare(
          `INSERT INTO students (id, firebase_uid, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'OWNER', ?, ?, 'owner', 'approved', ?, ?)`
        ).run(
          ownerId,
          input.firebaseUid,
          cls.id,
          ownerName,
          normalizedEmail,
          hashPassword(crypto4.randomBytes(24).toString("hex")),
          now,
          now
        );
        this.logAudit(ownerId, "owner_bootstrapped_firebase", "students", ownerId, null, {
          email: normalizedEmail,
          display_name: ownerName
        });
        return this.getStudentById(ownerId);
      }
    }
    return null;
  }
  async registerFirebaseStudent(input) {
    const cls = await this.getClassRecord();
    if (cls.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error("Invalid Class 5E invite code. Ask the Sangrah owner for the current code.");
    }
    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === "OWNER") throw new Error('Roll number "OWNER" is reserved.');
    const existingRoll = this.db.prepare("SELECT id FROM students WHERE class_id = ? AND UPPER(roll_number) = ?").get(cls.id, normalizedRoll);
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5E.`);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const studentId = crypto4.randomUUID();
    this.db.prepare(
      `INSERT INTO students (id, firebase_uid, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'student', 'pending', ?, ?)`
    ).run(
      studentId,
      input.firebaseUid,
      cls.id,
      input.displayName.trim(),
      normalizedRoll,
      input.email?.trim().toLowerCase() || null,
      hashPassword(crypto4.randomBytes(24).toString("hex")),
      now,
      now
    );
    const created = await this.getStudentById(studentId);
    if (!created) throw new Error("Failed to create Firebase student record");
    return created;
  }
  async getStudentById(id) {
    const row = this.db.prepare("SELECT * FROM students WHERE id = ? LIMIT 1").get(id);
    return row ? this.mapStudent(row) : null;
  }
  async listStudents() {
    const rows = this.db.prepare(
      `SELECT * FROM students
         ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END,
                  CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                  roll_number ASC`
    ).all();
    return rows.map((r) => this.mapStudent(r));
  }
  async updateStudentByOwner(actorId, studentId, updates) {
    const prev = await this.getStudentById(studentId);
    if (!prev) throw new Error("Student not found");
    if (prev.role === "owner" && updates.status && updates.status !== "approved") {
      throw new Error("The sole owner account cannot be suspended.");
    }
    const nextName = updates.display_name?.trim() || prev.display_name;
    const nextRoll = updates.roll_number?.trim().toUpperCase() || prev.roll_number;
    const nextStatus = prev.role === "owner" ? "approved" : updates.status || prev.status;
    if (nextRoll !== prev.roll_number) {
      const dup = this.db.prepare("SELECT id FROM students WHERE class_id = ? AND UPPER(roll_number) = ? AND id <> ?").get(prev.class_id, nextRoll, studentId);
      if (dup) {
        throw new Error(`Roll number "${nextRoll}" is already assigned to another student.`);
      }
    }
    this.db.prepare("UPDATE students SET display_name = ?, roll_number = ?, status = ?, updated_at = ? WHERE id = ?").run(nextName, nextRoll, nextStatus, (/* @__PURE__ */ new Date()).toISOString(), studentId);
    const updated = await this.getStudentById(studentId);
    this.logAudit(
      actorId,
      prev.status !== updated.status ? `student_${updated.status}` : "student_updated",
      "students",
      studentId,
      { display_name: prev.display_name, roll_number: prev.roll_number, status: prev.status },
      { display_name: updated.display_name, roll_number: updated.roll_number, status: updated.status }
    );
    return updated;
  }
  async listSubjects() {
    const rows = this.db.prepare("SELECT * FROM subjects ORDER BY sort_order ASC").all();
    return rows.map((r) => ({
      id: String(r.id),
      class_id: String(r.class_id),
      name: String(r.name),
      short_name: String(r.short_name),
      code: String(r.code),
      sort_order: Number(r.sort_order),
      is_active: Boolean(r.is_active)
    }));
  }
  async updateSubjectByOwner(actorId, subjectId, updates) {
    const row = this.db.prepare("SELECT * FROM subjects WHERE id = ?").get(subjectId);
    if (!row) throw new Error("Subject not found");
    const nextName = updates.name?.trim() || String(row.name);
    const nextShort = updates.short_name?.trim() || String(row.short_name);
    const nextActive = updates.is_active !== void 0 ? updates.is_active ? 1 : 0 : Number(row.is_active);
    this.db.prepare("UPDATE subjects SET name = ?, short_name = ?, is_active = ? WHERE id = ?").run(nextName, nextShort, nextActive, subjectId);
    this.logAudit(
      actorId,
      "subject_updated",
      "subjects",
      subjectId,
      { name: row.name, short_name: row.short_name, is_active: Boolean(row.is_active) },
      { name: nextName, short_name: nextShort, is_active: Boolean(nextActive) }
    );
    return {
      id: String(row.id),
      class_id: String(row.class_id),
      name: nextName,
      short_name: nextShort,
      code: String(row.code),
      sort_order: Number(row.sort_order),
      is_active: Boolean(nextActive)
    };
  }
  async getDashboardSummary(selectedDate, isOwner) {
    const todayIst = getTodayIstDate();
    const subjects = await this.listSubjects();
    const subjectStats = subjects.map((subj) => {
      const dateCount = this.db.prepare(
        `SELECT COUNT(*) AS cnt FROM tasks
           WHERE subject_id = ? AND academic_date = ? AND merged_into_task_id IS NULL`
      ).get(subj.id, selectedDate);
      const totalCount = this.db.prepare(
        `SELECT COUNT(*) AS cnt FROM tasks
           WHERE subject_id = ? AND merged_into_task_id IS NULL`
      ).get(subj.id);
      const finalisedCount = this.db.prepare(
        `SELECT COUNT(*) AS cnt FROM tasks
           WHERE subject_id = ? AND status = 'finalised' AND merged_into_task_id IS NULL`
      ).get(subj.id);
      const missingCount = this.db.prepare(
        `SELECT COUNT(*) AS cnt FROM notebook_page_selections nps
           JOIN tasks t ON t.id = nps.task_id
           WHERE t.subject_id = ? AND t.merged_into_task_id IS NULL
             AND nps.include_in_compilation = 1
             AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)`
      ).get(subj.id);
      return {
        ...subj,
        dateTaskCount: Number(dateCount.cnt),
        totalTaskCount: Number(totalCount.cnt),
        finalisedTaskCount: Number(finalisedCount.cnt),
        missingPagesCount: Number(missingCount.cnt)
      };
    });
    const todayTasks = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM tasks WHERE academic_date = ? AND merged_into_task_id IS NULL`
    ).get(selectedDate);
    const pendingReview = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM tasks WHERE status <> 'finalised' AND merged_into_task_id IS NULL`
    ).get();
    const missingPages = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM notebook_page_selections nps
         JOIN tasks t ON t.id = nps.task_id
         WHERE t.merged_into_task_id IS NULL
           AND nps.include_in_compilation = 1
           AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)`
    ).get();
    const openReports = this.db.prepare(`SELECT COUNT(*) AS cnt FROM reports WHERE status = 'open'`).get();
    const pendingStudents = this.db.prepare(`SELECT COUNT(*) AS cnt FROM students WHERE status = 'pending'`).get();
    const latestSubmissions = (await this.listSubmissions({ includeHidden: isOwner }, isOwner)).slice(0, 6);
    const recentPdfs = (await this.listPdfArchives(isOwner)).slice(0, 5);
    const recentDateRows = this.db.prepare(
      `SELECT t.academic_date,
                COUNT(DISTINCT t.id) AS task_count,
                COUNT(DISTINCT CASE WHEN s.is_hidden = 0 THEN s.id END) AS submission_count
         FROM tasks t
         LEFT JOIN submissions s ON s.task_id = t.id
         WHERE t.merged_into_task_id IS NULL
         GROUP BY t.academic_date
         ORDER BY t.academic_date DESC
         LIMIT 10`
    ).all();
    return {
      selectedDate,
      todayIst,
      subjects: subjectStats,
      todayTaskCount: Number(todayTasks.cnt),
      pendingReviewCount: Number(pendingReview.cnt),
      missingNotebookPagesCount: Number(missingPages.cnt),
      openReportsCount: Number(openReports.cnt),
      pendingStudentsCount: Number(pendingStudents.cnt),
      latestSubmissions,
      recentPdfs,
      recentDates: recentDateRows.map((r) => ({
        academic_date: String(r.academic_date),
        task_count: Number(r.task_count),
        submission_count: Number(r.submission_count)
      }))
    };
  }
  async attachSignedUrlsToPages(pages) {
    return Promise.all(
      pages.map(async (p) => ({
        ...p,
        signed_url: await this.storage.getSignedUrl("notebook-pages", p.storage_path, 3600)
      }))
    );
  }
  mapTaskSummaryRow(row) {
    return {
      id: String(row.id),
      class_id: String(row.class_id),
      subject_id: String(row.subject_id),
      subject_name: String(row.subject_name),
      subject_short_name: String(row.subject_short_name),
      subject_code: String(row.subject_code),
      academic_date: String(row.academic_date),
      title: String(row.title),
      chapter: row.chapter ? String(row.chapter) : null,
      exercise: row.exercise ? String(row.exercise) : null,
      page_numbers: row.page_numbers ? String(row.page_numbers) : null,
      question_numbers: row.question_numbers ? String(row.question_numbers) : null,
      instructions: row.instructions ? String(row.instructions) : null,
      status: row.status,
      expected_page_count: Number(row.expected_page_count),
      created_by: String(row.created_by),
      created_by_name: String(row.created_by_name),
      finalised_by: row.finalised_by ? String(row.finalised_by) : null,
      finalised_at: row.finalised_at ? String(row.finalised_at) : null,
      merged_into_task_id: row.merged_into_task_id ? String(row.merged_into_task_id) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      submission_count: Number(row.submission_count ?? 0),
      total_pages_uploaded: Number(row.total_pages_uploaded ?? 0),
      selected_pages_count: Number(row.selected_pages_count ?? 0),
      missing_pages_count: Number(row.missing_pages_count ?? 0)
    };
  }
  async listTasks(filters, isOwner) {
    const where = [];
    const params = [];
    if (!filters.includeMerged) {
      where.push("t.merged_into_task_id IS NULL");
    }
    if (filters.subjectId) {
      where.push("t.subject_id = ?");
      params.push(filters.subjectId);
    }
    if (filters.academicDate) {
      where.push("t.academic_date = ?");
      params.push(filters.academicDate);
    }
    if (filters.dateFrom) {
      where.push("t.academic_date >= ?");
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      where.push("t.academic_date <= ?");
      params.push(filters.dateTo);
    }
    if (filters.status) {
      where.push("t.status = ?");
      params.push(filters.status);
    }
    if (filters.contributorId) {
      where.push(
        `EXISTS (SELECT 1 FROM submissions subf WHERE subf.task_id = t.id AND subf.contributor_id = ? ${isOwner ? "" : "AND subf.is_hidden = 0"})`
      );
      params.push(filters.contributorId);
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      where.push(
        `(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.chapter, '')) LIKE ? OR LOWER(COALESCE(t.exercise, '')) LIKE ? OR LOWER(COALESCE(t.question_numbers, '')) LIKE ? OR LOWER(subj.name) LIKE ? OR t.academic_date LIKE ? OR EXISTS (
          SELECT 1 FROM submissions sq JOIN students stq ON stq.id = sq.contributor_id
          WHERE sq.task_id = t.id AND LOWER(stq.display_name) LIKE ?
        ))`
      );
      params.push(q, q, q, q, q, q, q);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const hiddenFilter = isOwner ? "" : "AND sub.is_hidden = 0";
    const rows = this.db.prepare(
      `SELECT t.*,
                subj.name AS subject_name,
                subj.short_name AS subject_short_name,
                subj.code AS subject_code,
                creator.display_name AS created_by_name,
                (SELECT COUNT(*) FROM submissions sub WHERE sub.task_id = t.id ${hiddenFilter}) AS submission_count,
                (SELECT COUNT(*) FROM submission_pages sp JOIN submissions sub ON sub.id = sp.submission_id WHERE sub.task_id = t.id ${hiddenFilter}) AS total_pages_uploaded,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND nps.selected_submission_page_id IS NOT NULL) AS selected_pages_count,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)) AS missing_pages_count
         FROM tasks t
         JOIN subjects subj ON subj.id = t.subject_id
         JOIN students creator ON creator.id = t.created_by
         ${whereSql}
         ORDER BY t.academic_date DESC, subj.sort_order ASC, t.created_at DESC`
    ).all(...params);
    return rows.map((r) => this.mapTaskSummaryRow(r));
  }
  ensureTaskSlots(taskId, minSlots) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const existing = this.db.prepare("SELECT MAX(slot_number) AS max_slot FROM notebook_page_selections WHERE task_id = ?").get(taskId);
    const currentMax = Number(existing.max_slot ?? 0);
    if (minSlots <= currentMax) return;
    const insertSlot = this.db.prepare(
      `INSERT OR IGNORE INTO notebook_page_selections
       (id, task_id, slot_number, selected_submission_page_id, rotation_override, slot_status, include_in_compilation, selected_by, note, updated_at)
       VALUES (?, ?, ?, NULL, 0, 'awaiting_review', 1, NULL, NULL, ?)`
    );
    for (let slot = currentMax + 1; slot <= minSlots; slot++) {
      insertSlot.run(crypto4.randomUUID(), taskId, slot, now);
    }
  }
  recomputeTaskStatus(taskId) {
    const task = this.db.prepare("SELECT status FROM tasks WHERE id = ?").get(taskId);
    if (!task || task.status === "finalised") return;
    const slots = this.db.prepare(
      "SELECT slot_status, selected_submission_page_id, include_in_compilation FROM notebook_page_selections WHERE task_id = ?"
    ).all(taskId);
    const included = slots.filter((s) => Boolean(s.include_in_compilation));
    const hasNeedsAttention = included.some(
      (s) => s.slot_status === "missing" || s.slot_status === "needs_replacement"
    );
    const hasSelected = included.some((s) => Boolean(s.selected_submission_page_id));
    let nextStatus = "awaiting_review";
    if (hasNeedsAttention) {
      nextStatus = "needs_attention";
    } else if (hasSelected) {
      nextStatus = "in_progress";
    }
    this.db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").run(nextStatus, (/* @__PURE__ */ new Date()).toISOString(), taskId);
  }
  async getTaskDetail(taskId, isOwner) {
    const hiddenFilter = isOwner ? "" : "AND sub.is_hidden = 0";
    const row = this.db.prepare(
      `SELECT t.*,
                subj.name AS subject_name,
                subj.short_name AS subject_short_name,
                subj.code AS subject_code,
                creator.display_name AS created_by_name,
                (SELECT COUNT(*) FROM submissions sub WHERE sub.task_id = t.id ${hiddenFilter}) AS submission_count,
                (SELECT COUNT(*) FROM submission_pages sp JOIN submissions sub ON sub.id = sp.submission_id WHERE sub.task_id = t.id ${hiddenFilter}) AS total_pages_uploaded,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND nps.selected_submission_page_id IS NOT NULL) AS selected_pages_count,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)) AS missing_pages_count
         FROM tasks t
         JOIN subjects subj ON subj.id = t.subject_id
         JOIN students creator ON creator.id = t.created_by
         WHERE t.id = ?
         LIMIT 1`
    ).get(taskId);
    if (!row) return null;
    const task = this.mapTaskSummaryRow(row);
    const submissions = await this.getSubmissionsForTask(taskId, isOwner);
    const maxPagesInSub = submissions.reduce((acc, s) => Math.max(acc, s.pages.length), 0);
    this.ensureTaskSlots(taskId, Math.max(task.expected_page_count, maxPagesInSub, 1));
    const pageById = /* @__PURE__ */ new Map();
    for (const sub of submissions) {
      if (sub.is_hidden && !isOwner) continue;
      for (const pg of sub.pages) {
        pageById.set(pg.id, pg);
      }
    }
    const selectionRows = this.db.prepare(
      `SELECT nps.*, st.display_name AS selected_by_name
         FROM notebook_page_selections nps
         LEFT JOIN students st ON st.id = nps.selected_by
         WHERE nps.task_id = ?
         ORDER BY nps.slot_number ASC`
    ).all(taskId);
    const historyRows = this.db.prepare(
      `SELECT pvh.*, st.display_name AS changed_by_name
         FROM page_version_history pvh
         JOIN students st ON st.id = pvh.changed_by
         WHERE pvh.task_id = ?
         ORDER BY pvh.created_at DESC`
    ).all(taskId);
    const historyBySelection = /* @__PURE__ */ new Map();
    for (const h of historyRows) {
      const selId = String(h.selection_id);
      const list = historyBySelection.get(selId) ?? [];
      list.push({
        id: String(h.id),
        selection_id: selId,
        task_id: String(h.task_id),
        slot_number: Number(h.slot_number),
        previous_submission_page_id: h.previous_submission_page_id ? String(h.previous_submission_page_id) : null,
        new_submission_page_id: h.new_submission_page_id ? String(h.new_submission_page_id) : null,
        previous_rotation: Number(h.previous_rotation),
        new_rotation: Number(h.new_rotation),
        action_type: h.action_type,
        changed_by: String(h.changed_by),
        changed_by_name: String(h.changed_by_name),
        reason: h.reason ? String(h.reason) : null,
        created_at: String(h.created_at)
      });
      historyBySelection.set(selId, list);
    }
    const selections = selectionRows.map((s) => {
      const slotNum = Number(s.slot_number);
      const selectedId = s.selected_submission_page_id ? String(s.selected_submission_page_id) : null;
      const selectedPage = selectedId ? pageById.get(selectedId) ?? null : null;
      const slotMatchingPages = [];
      const otherPages = [];
      for (const sub of submissions) {
        if (sub.is_hidden) continue;
        for (const pg of sub.pages) {
          if (pg.page_number === slotNum) {
            slotMatchingPages.push(pg);
          } else {
            otherPages.push(pg);
          }
        }
      }
      const alternatives = [...slotMatchingPages, ...otherPages];
      const effectiveStatus = deriveEffectiveSlotStatus({
        selectedPageId: selectedId,
        alternativesCount: slotMatchingPages.length > 0 ? slotMatchingPages.length : alternatives.length,
        currentStatus: s.slot_status,
        includeInCompilation: Boolean(s.include_in_compilation),
        taskFinalised: task.status === "finalised"
      });
      return {
        id: String(s.id),
        task_id: taskId,
        slot_number: slotNum,
        selected_submission_page_id: selectedId,
        rotation_override: Number(s.rotation_override),
        slot_status: effectiveStatus,
        include_in_compilation: Boolean(s.include_in_compilation),
        selected_by: s.selected_by ? String(s.selected_by) : null,
        selected_by_name: s.selected_by_name ? String(s.selected_by_name) : null,
        note: s.note ? String(s.note) : null,
        updated_at: String(s.updated_at),
        selected_page: selectedPage,
        alternatives,
        version_history: historyBySelection.get(String(s.id)) ?? []
      };
    });
    return {
      ...task,
      submissions,
      selections
    };
  }
  async getSubmissionsForTask(taskId, isOwner) {
    const subRows = this.db.prepare(
      `SELECT s.*, st.display_name AS contributor_name, st.roll_number AS contributor_roll,
                t.title AS task_title, t.subject_id, subj.name AS subject_name, subj.short_name AS subject_short_name
         FROM submissions s
         JOIN students st ON st.id = s.contributor_id
         JOIN tasks t ON t.id = s.task_id
         JOIN subjects subj ON subj.id = t.subject_id
         WHERE s.task_id = ? ${isOwner ? "" : "AND s.is_hidden = 0"}
         ORDER BY s.submitted_at DESC`
    ).all(taskId);
    return this.hydrateSubmissionRows(subRows);
  }
  async hydrateSubmissionRows(subRows) {
    const results = [];
    for (const s of subRows) {
      const pageRows = this.db.prepare("SELECT * FROM submission_pages WHERE submission_id = ? ORDER BY page_number ASC").all(String(s.id));
      const rawPages = pageRows.map((p) => ({
        id: String(p.id),
        submission_id: String(p.submission_id),
        page_number: Number(p.page_number),
        storage_bucket: String(p.storage_bucket),
        storage_path: String(p.storage_path),
        original_filename: String(p.original_filename),
        mime_type: String(p.mime_type),
        file_size_bytes: Number(p.file_size_bytes),
        width: Number(p.width),
        height: Number(p.height),
        rotation: Number(p.rotation),
        created_at: String(p.created_at),
        contributor_id: String(s.contributor_id),
        contributor_name: String(s.contributor_name),
        contributor_roll: String(s.contributor_roll),
        submitted_at: String(s.submitted_at)
      }));
      const pages = await this.attachSignedUrlsToPages(rawPages);
      results.push({
        id: String(s.id),
        task_id: String(s.task_id),
        contributor_id: String(s.contributor_id),
        contributor_name: String(s.contributor_name),
        contributor_roll: String(s.contributor_roll),
        academic_date: String(s.academic_date),
        notes: s.notes ? String(s.notes) : null,
        confirmation_checked: Boolean(s.confirmation_checked),
        is_hidden: Boolean(s.is_hidden),
        hidden_reason: s.hidden_reason ? String(s.hidden_reason) : null,
        submitted_at: String(s.submitted_at),
        pages,
        task_title: s.task_title ? String(s.task_title) : void 0,
        subject_id: s.subject_id ? String(s.subject_id) : void 0,
        subject_name: s.subject_name ? String(s.subject_name) : void 0,
        subject_short_name: s.subject_short_name ? String(s.subject_short_name) : void 0
      });
    }
    return results;
  }
  async createTask(input) {
    const id = crypto4.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const expectedPages = Math.max(1, Math.min(50, input.expectedPageCount || 1));
    this.db.prepare(
      `INSERT INTO tasks
         (id, class_id, subject_id, academic_date, title, chapter, exercise, page_numbers, question_numbers, instructions, status, expected_page_count, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_review', ?, ?, ?, ?)`
    ).run(
      id,
      input.classId,
      input.subjectId,
      input.academicDate,
      input.title.trim(),
      input.chapter?.trim() || null,
      input.exercise?.trim() || null,
      input.pageNumbers?.trim() || null,
      input.questionNumbers?.trim() || null,
      input.instructions?.trim() || null,
      expectedPages,
      input.createdBy,
      now,
      now
    );
    this.ensureTaskSlots(id, expectedPages);
    const created = await this.getTaskDetail(id, true);
    if (!created) throw new Error("Failed to load created task");
    return created;
  }
  async updateTaskByOwner(actorId, taskId, updates) {
    const prev = await this.getTaskDetail(taskId, true);
    if (!prev) throw new Error("Task not found");
    const nextDate = updates.academic_date || prev.academic_date;
    const nextTitle = updates.title?.trim() || prev.title;
    const nextSubjectId = updates.subject_id || prev.subject_id;
    const nextChapter = updates.chapter !== void 0 ? updates.chapter : prev.chapter;
    const nextExercise = updates.exercise !== void 0 ? updates.exercise : prev.exercise;
    const nextPages = updates.page_numbers !== void 0 ? updates.page_numbers : prev.page_numbers;
    const nextQuestions = updates.question_numbers !== void 0 ? updates.question_numbers : prev.question_numbers;
    const nextInstructions = updates.instructions !== void 0 ? updates.instructions : prev.instructions;
    this.db.prepare(
      `UPDATE tasks
         SET academic_date = ?, title = ?, subject_id = ?, chapter = ?, exercise = ?,
             page_numbers = ?, question_numbers = ?, instructions = ?, updated_at = ?
         WHERE id = ?`
    ).run(
      nextDate,
      nextTitle,
      nextSubjectId,
      nextChapter,
      nextExercise,
      nextPages,
      nextQuestions,
      nextInstructions,
      (/* @__PURE__ */ new Date()).toISOString(),
      taskId
    );
    if (nextDate !== prev.academic_date) {
      this.logAudit(
        actorId,
        "task_academic_date_changed",
        "tasks",
        taskId,
        { academic_date: prev.academic_date, title: prev.title },
        { academic_date: nextDate, title: nextTitle },
        updates.date_change_reason?.trim() || "Academic date updated by owner"
      );
    } else {
      this.logAudit(
        actorId,
        "task_updated",
        "tasks",
        taskId,
        { title: prev.title, subject_id: prev.subject_id },
        { title: nextTitle, subject_id: nextSubjectId }
      );
    }
    return await this.getTaskDetail(taskId, true);
  }
  async mergeTasksByOwner(actorId, sourceTaskId, targetTaskId, reason) {
    if (sourceTaskId === targetTaskId) {
      throw new Error("Cannot merge a task into itself.");
    }
    const source = await this.getTaskDetail(sourceTaskId, true);
    const target = await this.getTaskDetail(targetTaskId, true);
    if (!source || !target) throw new Error("Source or target task not found");
    this.db.prepare("UPDATE submissions SET task_id = ? WHERE task_id = ?").run(targetTaskId, sourceTaskId);
    this.db.prepare("UPDATE reports SET task_id = ? WHERE task_id = ?").run(targetTaskId, sourceTaskId);
    this.db.prepare("UPDATE tasks SET merged_into_task_id = ?, updated_at = ? WHERE id = ?").run(targetTaskId, (/* @__PURE__ */ new Date()).toISOString(), sourceTaskId);
    this.logAudit(
      actorId,
      "tasks_merged",
      "tasks",
      targetTaskId,
      { source_task_id: sourceTaskId, source_title: source.title },
      { target_task_id: targetTaskId, target_title: target.title },
      reason?.trim() || `Merged "${source.title}" into "${target.title}"`
    );
    return await this.getTaskDetail(targetTaskId, true);
  }
  async finaliseTaskByOwner(actorId, taskId, finalised) {
    const task = await this.getTaskDetail(taskId, true);
    if (!task) throw new Error("Task not found");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (finalised) {
      const check = checkTaskFinalisationEligibility(task.selections ?? []);
      if (!check.canFinalise) {
        throw new Error(check.reason ?? "Task is not eligible for finalisation.");
      }
      this.db.prepare(
        `UPDATE tasks SET status = 'finalised', finalised_by = ?, finalised_at = ?, updated_at = ? WHERE id = ?`
      ).run(actorId, now, now, taskId);
      this.db.prepare(
        `UPDATE notebook_page_selections
           SET slot_status = 'finalised', updated_at = ?
           WHERE task_id = ? AND include_in_compilation = 1 AND selected_submission_page_id IS NOT NULL`
      ).run(now, taskId);
      this.logAudit(actorId, "task_finalised", "tasks", taskId, { status: task.status }, { status: "finalised" });
    } else {
      this.db.prepare(
        `UPDATE tasks SET status = 'in_progress', finalised_by = NULL, finalised_at = NULL, updated_at = ? WHERE id = ?`
      ).run(now, taskId);
      this.db.prepare(
        `UPDATE notebook_page_selections
           SET slot_status = 'selected', updated_at = ?
           WHERE task_id = ? AND slot_status = 'finalised'`
      ).run(now, taskId);
      this.recomputeTaskStatus(taskId);
      this.logAudit(
        actorId,
        "task_reopened",
        "tasks",
        taskId,
        { status: "finalised" },
        { status: "in_progress" }
      );
    }
    return await this.getTaskDetail(taskId, true);
  }
  async createSubmission(input) {
    if (!input.confirmationChecked) {
      throw new Error("Mandatory accuracy confirmation must be checked before submission.");
    }
    if (!input.pages.length) {
      throw new Error("At least one notebook page image is required.");
    }
    const taskExists = this.db.prepare("SELECT id, expected_page_count FROM tasks WHERE id = ?").get(input.taskId);
    if (!taskExists) throw new Error("Selected task does not exist.");
    const submissionId = crypto4.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    this.db.prepare(
      `INSERT INTO submissions (id, task_id, contributor_id, academic_date, notes, confirmation_checked, is_hidden, submitted_at)
         VALUES (?, ?, ?, ?, ?, 1, 0, ?)`
    ).run(
      submissionId,
      input.taskId,
      input.contributorId,
      input.academicDate,
      input.notes?.trim() || null,
      now
    );
    const insertPage = this.db.prepare(
      `INSERT INTO submission_pages
       (id, submission_id, page_number, storage_bucket, storage_path, original_filename, mime_type, file_size_bytes, width, height, rotation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of input.pages) {
      insertPage.run(
        crypto4.randomUUID(),
        submissionId,
        p.pageNumber,
        p.storageBucket,
        p.storagePath,
        p.originalFilename,
        p.mimeType,
        p.fileSizeBytes,
        p.width,
        p.height,
        normalizeRotation(p.rotation),
        now
      );
    }
    const nextExpected = Math.max(taskExists.expected_page_count, input.pages.length);
    if (nextExpected > taskExists.expected_page_count) {
      this.db.prepare("UPDATE tasks SET expected_page_count = ?, updated_at = ? WHERE id = ?").run(nextExpected, now, input.taskId);
    }
    this.ensureTaskSlots(input.taskId, nextExpected);
    const hydrated = await this.listSubmissions({ includeHidden: true }, true);
    const created = hydrated.find((s) => s.id === submissionId);
    if (!created) throw new Error("Failed to retrieve created submission");
    return created;
  }
  async listSubmissions(filters, isOwner) {
    const where = ["t.merged_into_task_id IS NULL"];
    const params = [];
    if (!isOwner || !filters.includeHidden) {
      where.push("s.is_hidden = 0");
    }
    if (filters.subjectId) {
      where.push("t.subject_id = ?");
      params.push(filters.subjectId);
    }
    if (filters.academicDate) {
      where.push("t.academic_date = ?");
      params.push(filters.academicDate);
    }
    if (filters.dateFrom) {
      where.push("t.academic_date >= ?");
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      where.push("t.academic_date <= ?");
      params.push(filters.dateTo);
    }
    if (filters.contributorId) {
      where.push("s.contributor_id = ?");
      params.push(filters.contributorId);
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      where.push(
        `(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.chapter, '')) LIKE ? OR LOWER(COALESCE(t.exercise, '')) LIKE ? OR LOWER(subj.name) LIKE ? OR LOWER(st.display_name) LIKE ? OR t.academic_date LIKE ?)`
      );
      params.push(q, q, q, q, q, q);
    }
    const subRows = this.db.prepare(
      `SELECT s.*, st.display_name AS contributor_name, st.roll_number AS contributor_roll,
                t.title AS task_title, t.subject_id, subj.name AS subject_name, subj.short_name AS subject_short_name
         FROM submissions s
         JOIN students st ON st.id = s.contributor_id
         JOIN tasks t ON t.id = s.task_id
         JOIN subjects subj ON subj.id = t.subject_id
         WHERE ${where.join(" AND ")}
         ORDER BY s.submitted_at DESC`
    ).all(...params);
    return this.hydrateSubmissionRows(subRows);
  }
  async moderateSubmissionByOwner(actorId, submissionId, updates) {
    const existing = this.db.prepare("SELECT * FROM submissions WHERE id = ?").get(submissionId);
    if (!existing) throw new Error("Submission not found");
    this.db.prepare("UPDATE submissions SET is_hidden = ?, hidden_reason = ? WHERE id = ?").run(updates.is_hidden ? 1 : 0, updates.hidden_reason?.trim() || null, submissionId);
    this.logAudit(
      actorId,
      updates.is_hidden ? "submission_hidden" : "submission_restored",
      "submissions",
      submissionId,
      { is_hidden: Boolean(existing.is_hidden) },
      { is_hidden: updates.is_hidden, hidden_reason: updates.hidden_reason ?? null }
    );
    const all = await this.listSubmissions({ includeHidden: true }, true);
    const updated = all.find((s) => s.id === submissionId);
    if (!updated) throw new Error("Submission not found after update");
    return updated;
  }
  async deleteSubmissionByOwner(actorId, submissionId, reason) {
    const existing = this.db.prepare("SELECT * FROM submissions WHERE id = ?").get(submissionId);
    if (!existing) throw new Error("Submission not found");
    const pages = this.db.prepare("SELECT storage_path FROM submission_pages WHERE submission_id = ?").all(submissionId);
    this.db.prepare("DELETE FROM submissions WHERE id = ?").run(submissionId);
    for (const p of pages) {
      await this.storage.deleteObject("notebook-pages", p.storage_path).catch(() => {
      });
    }
    this.logAudit(
      actorId,
      "submission_deleted",
      "submissions",
      submissionId,
      { task_id: existing.task_id, contributor_id: existing.contributor_id },
      null,
      reason?.trim() || "Removed by owner"
    );
  }
  async selectNotebookPage(actorId, actorRole, taskId, slotNumber, input) {
    this.ensureTaskSlots(taskId, slotNumber);
    const current = this.db.prepare("SELECT * FROM notebook_page_selections WHERE task_id = ? AND slot_number = ?").get(taskId, slotNumber);
    const selectionId = String(current.id);
    const prevPageId = current.selected_submission_page_id ? String(current.selected_submission_page_id) : null;
    const prevRotation = Number(current.rotation_override);
    if (actorRole !== "owner") {
      if (!input.submissionPageId) {
        throw new Error("Select a replacement page to suggest.");
      }
      this.db.prepare(
        `INSERT INTO page_version_history
           (id, selection_id, task_id, slot_number, previous_submission_page_id, new_submission_page_id, previous_rotation, new_rotation, action_type, changed_by, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'student_suggestion', ?, ?, ?)`
      ).run(
        crypto4.randomUUID(),
        selectionId,
        taskId,
        slotNumber,
        prevPageId,
        input.submissionPageId,
        prevRotation,
        prevRotation,
        actorId,
        input.reason?.trim() || "Suggested clearer alternative page for review",
        (/* @__PURE__ */ new Date()).toISOString()
      );
      const detail2 = await this.getTaskDetail(taskId, false);
      const slot2 = detail2?.selections?.find((s) => s.slot_number === slotNumber);
      if (!slot2) throw new Error("Slot not found");
      return slot2;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextPageId = input.submissionPageId !== void 0 ? input.submissionPageId : prevPageId;
    const nextRotation = input.rotationOverride !== void 0 ? normalizeRotation(input.rotationOverride) : prevRotation;
    const nextInclude = input.includeInCompilation !== void 0 ? input.includeInCompilation ? 1 : 0 : Number(current.include_in_compilation);
    let nextStatus = input.slotStatus ?? current.slot_status;
    if (!input.slotStatus) {
      if (!nextInclude) {
        nextStatus = "awaiting_review";
      } else if (nextPageId) {
        nextStatus = "selected";
      } else {
        nextStatus = "missing";
      }
    }
    const nextNote = input.note !== void 0 ? input.note : current.note ? String(current.note) : null;
    this.db.prepare(
      `UPDATE notebook_page_selections
         SET selected_submission_page_id = ?, rotation_override = ?, slot_status = ?,
             include_in_compilation = ?, selected_by = ?, note = ?, updated_at = ?
         WHERE id = ?`
    ).run(nextPageId, nextRotation, nextStatus, nextInclude, actorId, nextNote, now, selectionId);
    const actionType = input.actionType ?? (nextStatus === "missing" ? "mark_missing" : nextStatus === "needs_replacement" ? "mark_needs_replacement" : !nextInclude ? "remove_from_compilation" : prevPageId && nextPageId && prevPageId !== nextPageId ? "replace" : prevRotation !== nextRotation && prevPageId === nextPageId ? "rotate" : "select");
    this.db.prepare(
      `INSERT INTO page_version_history
         (id, selection_id, task_id, slot_number, previous_submission_page_id, new_submission_page_id, previous_rotation, new_rotation, action_type, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto4.randomUUID(),
      selectionId,
      taskId,
      slotNumber,
      prevPageId,
      nextPageId,
      prevRotation,
      nextRotation,
      actionType,
      actorId,
      input.reason?.trim() || null,
      now
    );
    this.recomputeTaskStatus(taskId);
    this.logAudit(
      actorId,
      `notebook_page_${actionType}`,
      "notebook_page_selections",
      selectionId,
      {
        slot_number: slotNumber,
        selected_submission_page_id: prevPageId,
        rotation_override: prevRotation
      },
      {
        slot_number: slotNumber,
        selected_submission_page_id: nextPageId,
        rotation_override: nextRotation,
        slot_status: nextStatus,
        include_in_compilation: Boolean(nextInclude)
      },
      input.reason ?? null
    );
    const detail = await this.getTaskDetail(taskId, true);
    const slot = detail?.selections?.find((s) => s.slot_number === slotNumber);
    if (!slot) throw new Error("Slot not found after update");
    return slot;
  }
  async addNotebookSlot(actorId, taskId, note) {
    const row = this.db.prepare("SELECT MAX(slot_number) AS max_slot FROM notebook_page_selections WHERE task_id = ?").get(taskId);
    const nextSlot = Number(row.max_slot ?? 0) + 1;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const id = crypto4.randomUUID();
    this.db.prepare(
      `INSERT INTO notebook_page_selections
         (id, task_id, slot_number, selected_submission_page_id, rotation_override, slot_status, include_in_compilation, selected_by, note, updated_at)
         VALUES (?, ?, ?, NULL, 0, 'missing', 1, ?, ?, ?)`
    ).run(id, taskId, nextSlot, actorId, note?.trim() || "Missing page slot added by owner", now);
    this.db.prepare("UPDATE tasks SET expected_page_count = ?, updated_at = ? WHERE id = ?").run(nextSlot, now, taskId);
    this.recomputeTaskStatus(taskId);
    this.logAudit(actorId, "notebook_slot_added", "notebook_page_selections", id, null, {
      task_id: taskId,
      slot_number: nextSlot
    });
    const detail = await this.getTaskDetail(taskId, true);
    return detail.selections.find((s) => s.slot_number === nextSlot);
  }
  async reorderNotebookSlots(actorId, taskId, orderedSelectionIds) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    orderedSelectionIds.forEach((selId, idx) => {
      this.db.prepare("UPDATE notebook_page_selections SET slot_number = ? WHERE id = ? AND task_id = ?").run(1e3 + idx + 1, selId, taskId);
    });
    orderedSelectionIds.forEach((selId, idx) => {
      this.db.prepare("UPDATE notebook_page_selections SET slot_number = ?, updated_at = ? WHERE id = ? AND task_id = ?").run(idx + 1, now, selId, taskId);
    });
    this.logAudit(actorId, "notebook_slots_reordered", "tasks", taskId, null, {
      ordered_selection_ids: orderedSelectionIds
    });
    const detail = await this.getTaskDetail(taskId, true);
    return detail?.selections ?? [];
  }
  async restorePageVersion(actorId, versionHistoryId, reason) {
    const hist = this.db.prepare("SELECT * FROM page_version_history WHERE id = ?").get(versionHistoryId);
    if (!hist) throw new Error("Version history record not found");
    const targetPageId = hist.previous_submission_page_id ? String(hist.previous_submission_page_id) : null;
    return this.selectNotebookPage(
      actorId,
      "owner",
      String(hist.task_id),
      Number(hist.slot_number),
      {
        submissionPageId: targetPageId,
        rotationOverride: Number(hist.previous_rotation),
        slotStatus: targetPageId ? "selected" : "missing",
        includeInCompilation: true,
        actionType: "restore",
        reason: reason?.trim() || "Restored previous page from version history"
      }
    );
  }
  async createReport(input) {
    const id = crypto4.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    this.db.prepare(
      `INSERT INTO reports (id, task_id, submission_id, submission_page_id, reported_by, reason_category, details, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`
    ).run(
      id,
      input.taskId,
      input.submissionId,
      input.submissionPageId ?? null,
      input.reportedBy,
      input.reasonCategory,
      input.details.trim(),
      now
    );
    const list = await this.listReports(input.reportedBy, true);
    return list.find((r) => r.id === id);
  }
  async listReports(requesterId, isOwner) {
    const rows = this.db.prepare(
      `SELECT r.*, t.title AS task_title, subj.name AS subject_name, st.display_name AS reported_by_name
         FROM reports r
         JOIN tasks t ON t.id = r.task_id
         JOIN subjects subj ON subj.id = t.subject_id
         JOIN students st ON st.id = r.reported_by
         ${isOwner ? "" : "WHERE r.reported_by = ?"}
         ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC`
    ).all(...isOwner ? [] : [requesterId]);
    return rows.map((r) => ({
      id: String(r.id),
      task_id: String(r.task_id),
      task_title: String(r.task_title),
      subject_name: String(r.subject_name),
      submission_id: String(r.submission_id),
      submission_page_id: r.submission_page_id ? String(r.submission_page_id) : null,
      reported_by: String(r.reported_by),
      reported_by_name: String(r.reported_by_name),
      reason_category: r.reason_category,
      details: String(r.details),
      status: r.status,
      owner_note: r.owner_note ? String(r.owner_note) : null,
      reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
      reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
      created_at: String(r.created_at)
    }));
  }
  async reviewReportByOwner(actorId, reportId, updates) {
    const existing = this.db.prepare("SELECT * FROM reports WHERE id = ?").get(reportId);
    if (!existing) throw new Error("Report not found");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    this.db.prepare(
      `UPDATE reports SET status = ?, owner_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`
    ).run(updates.status, updates.owner_note?.trim() || null, actorId, now, reportId);
    this.logAudit(
      actorId,
      "report_reviewed",
      "reports",
      reportId,
      { status: existing.status },
      { status: updates.status, owner_note: updates.owner_note ?? null }
    );
    const list = await this.listReports(actorId, true);
    return list.find((r) => r.id === reportId);
  }
  async buildPdfCompilationPayload(params) {
    const cls = await this.getClassRecord();
    const subjects = await this.listSubjects();
    const subjectMap = new Map(subjects.map((s) => [s.id, s]));
    let tasks = [];
    let title = "";
    let subjectName = null;
    let academicDate = null;
    if (params.pdfType === "daily_combined") {
      academicDate = params.academicDate || getTodayIstDate();
      tasks = await this.listTasks({ academicDate }, true);
      title = `Class 5 Daily Work \u2014 ${academicDate}`;
    } else if (params.pdfType === "subject_notebook") {
      if (!params.subjectId) throw new Error("Subject is required for Subject Notebook PDF.");
      const subj = subjectMap.get(params.subjectId);
      if (!subj) throw new Error("Subject not found.");
      subjectName = subj.name;
      tasks = await this.listTasks({ subjectId: params.subjectId }, true);
      tasks.sort((a, b) => a.academic_date.localeCompare(b.academic_date));
      title = `Class 5 ${subj.short_name} Digital Notebook`;
    } else {
      tasks = await this.listTasks({}, true);
      tasks.sort((a, b) => {
        const sA = subjectMap.get(a.subject_id)?.sort_order ?? 99;
        const sB = subjectMap.get(b.subject_id)?.sort_order ?? 99;
        if (sA !== sB) return sA - sB;
        return a.academic_date.localeCompare(b.academic_date);
      });
      title = "Complete Class 5 Digital Notebook";
    }
    const versionRow = this.db.prepare(
      `SELECT MAX(version_number) AS max_ver FROM daily_pdf_archives
         WHERE pdf_type = ?
           AND COALESCE(academic_date, '') = COALESCE(?, '')
           AND COALESCE(subject_id, '') = COALESCE(?, '')`
    ).get(params.pdfType, academicDate, params.subjectId ?? null);
    const nextVersionNumber = Number(versionRow.max_ver ?? 0) + 1;
    const entries = [];
    const warnings = [];
    let totalSelectedPages = 0;
    let totalMissingPages = 0;
    for (const summaryTask of tasks) {
      const detail = await this.getTaskDetail(summaryTask.id, true);
      if (!detail || !detail.selections) continue;
      const selectedPages = [];
      const missingSlots = [];
      for (const slot of detail.selections) {
        if (!slot.include_in_compilation) continue;
        if (!slot.selected_page || slot.slot_status === "missing") {
          missingSlots.push(slot.slot_number);
          totalMissingPages += 1;
          continue;
        }
        if (slot.slot_status === "needs_replacement") {
          warnings.push(
            `${detail.subject_short_name} \xB7 "${detail.title}" (Page ${slot.slot_number}) is marked "Needs replacement".`
          );
        }
        selectedPages.push({
          slot_number: slot.slot_number,
          slot_status: slot.slot_status,
          rotation: normalizeRotation(slot.rotation_override || slot.selected_page.rotation),
          width: slot.selected_page.width || 1200,
          height: slot.selected_page.height || 1600,
          contributor_name: slot.selected_page.contributor_name || "Student",
          contributor_roll: slot.selected_page.contributor_roll || "",
          submitted_at: slot.selected_page.submitted_at || detail.created_at,
          signed_url: slot.selected_page.signed_url || "",
          mime_type: slot.selected_page.mime_type
        });
        totalSelectedPages += 1;
      }
      if (missingSlots.length > 0) {
        warnings.push(
          `${detail.subject_short_name} \xB7 "${detail.title}" (${detail.academic_date}) has ${missingSlots.length} missing page slot(s): Page ${missingSlots.join(", ")}.`
        );
      }
      if (selectedPages.length > 0) {
        entries.push({
          task: detail,
          pages: selectedPages,
          missingSlots
        });
      }
    }
    if (entries.length === 0) {
      warnings.push(
        "No explicitly selected notebook pages were found for this compilation scope. Select pages in the Digital Notebook before publishing."
      );
    }
    return {
      pdfType: params.pdfType,
      title,
      className: cls.name,
      academicDate,
      subjectName,
      nextVersionNumber,
      generatedAtIst: formatIstTimestamp((/* @__PURE__ */ new Date()).toISOString()),
      entries,
      warnings,
      totalSelectedPages,
      totalMissingPages
    };
  }
  async savePublishedPdfArchive(input) {
    const cls = await this.getClassRecord();
    const versionRow = this.db.prepare(
      `SELECT MAX(version_number) AS max_ver FROM daily_pdf_archives
         WHERE pdf_type = ?
           AND COALESCE(academic_date, '') = COALESCE(?, '')
           AND COALESCE(subject_id, '') = COALESCE(?, '')`
    ).get(input.pdfType, input.academicDate ?? null, input.subjectId ?? null);
    const versionNumber = Number(versionRow.max_ver ?? 0) + 1;
    const id = crypto4.randomUUID();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const safeSlug = `${input.pdfType}_v${versionNumber}_${id.slice(0, 8)}.pdf`;
    const storagePath = `class5/${safeSlug}`;
    await this.storage.uploadObject("pdf-archives", storagePath, input.pdfBuffer, "application/pdf");
    this.db.prepare(
      `UPDATE daily_pdf_archives
         SET status = 'archived'
         WHERE pdf_type = ?
           AND COALESCE(academic_date, '') = COALESCE(?, '')
           AND COALESCE(subject_id, '') = COALESCE(?, '')
           AND status = 'published'`
    ).run(input.pdfType, input.academicDate ?? null, input.subjectId ?? null);
    this.db.prepare(
      `INSERT INTO daily_pdf_archives
         (id, class_id, pdf_type, subject_id, academic_date, title, version_number, status, storage_bucket, storage_path, file_size_bytes, page_count, task_count, missing_pages_count, generation_warnings, generated_by, published_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'published', 'pdf-archives', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      cls.id,
      input.pdfType,
      input.subjectId ?? null,
      input.academicDate ?? null,
      input.title.trim(),
      versionNumber,
      storagePath,
      input.pdfBuffer.length,
      input.pageCount,
      input.taskCount,
      input.missingPagesCount,
      JSON.stringify(input.generationWarnings),
      input.actorId,
      now,
      now
    );
    this.logAudit(input.actorId, "pdf_published", "daily_pdf_archives", id, null, {
      title: input.title,
      pdf_type: input.pdfType,
      version_number: versionNumber,
      page_count: input.pageCount
    });
    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === id);
  }
  async listPdfArchives(isOwner) {
    const rows = this.db.prepare(
      `SELECT a.*, subj.name AS subject_name, st.display_name AS generated_by_name
         FROM daily_pdf_archives a
         LEFT JOIN subjects subj ON subj.id = a.subject_id
         JOIN students st ON st.id = a.generated_by
         ${isOwner ? "" : "WHERE a.status IN ('published', 'archived')"}
         ORDER BY a.published_at DESC`
    ).all();
    return Promise.all(
      rows.map(async (r) => {
        let warnings = [];
        try {
          warnings = JSON.parse(String(r.generation_warnings || "[]"));
        } catch {
          warnings = [];
        }
        return {
          id: String(r.id),
          class_id: String(r.class_id),
          pdf_type: r.pdf_type,
          subject_id: r.subject_id ? String(r.subject_id) : null,
          subject_name: r.subject_name ? String(r.subject_name) : null,
          academic_date: r.academic_date ? String(r.academic_date) : null,
          title: String(r.title),
          version_number: Number(r.version_number),
          status: r.status,
          storage_bucket: String(r.storage_bucket),
          storage_path: String(r.storage_path),
          file_size_bytes: Number(r.file_size_bytes),
          page_count: Number(r.page_count),
          task_count: Number(r.task_count),
          missing_pages_count: Number(r.missing_pages_count),
          generation_warnings: warnings,
          generated_by: String(r.generated_by),
          generated_by_name: String(r.generated_by_name),
          published_at: String(r.published_at),
          created_at: String(r.created_at),
          signed_url: await this.storage.getSignedUrl("pdf-archives", String(r.storage_path), 3600)
        };
      })
    );
  }
  async updatePdfArchiveStatus(actorId, archiveId, status) {
    const existing = this.db.prepare("SELECT * FROM daily_pdf_archives WHERE id = ?").get(archiveId);
    if (!existing) throw new Error("PDF archive not found");
    this.db.prepare("UPDATE daily_pdf_archives SET status = ? WHERE id = ?").run(status, archiveId);
    this.logAudit(
      actorId,
      "pdf_status_updated",
      "daily_pdf_archives",
      archiveId,
      { status: existing.status },
      { status }
    );
    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === archiveId);
  }
  async listAuditLogs(limit = 100) {
    const rows = this.db.prepare(
      `SELECT l.*, st.display_name AS actor_name, st.role AS actor_role
         FROM audit_logs l
         JOIN students st ON st.id = l.actor_id
         ORDER BY l.created_at DESC
         LIMIT ?`
    ).all(Math.max(1, Math.min(300, limit)));
    return rows.map((r) => ({
      id: String(r.id),
      actor_id: String(r.actor_id),
      actor_name: String(r.actor_name),
      actor_role: r.actor_role,
      action: String(r.action),
      entity_type: String(r.entity_type),
      entity_id: r.entity_id ? String(r.entity_id) : null,
      previous_value: r.previous_value ? JSON.parse(String(r.previous_value)) : null,
      new_value: r.new_value ? JSON.parse(String(r.new_value)) : null,
      note: r.note ? String(r.note) : null,
      created_at: String(r.created_at)
    }));
  }
};

// server/db/supabaseAdapter.ts
import crypto5 from "node:crypto";
import { createClient } from "@supabase/supabase-js";
function syntheticStudentEmail(rollNumber) {
  const safe = rollNumber.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `roll-${safe}@class5.classwork.local`;
}
var SupabaseClassworkRepository = class {
  constructor(supabaseUrl, supabaseAnonKey, supabaseServiceRoleKey, storage) {
    this.admin = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    this.anon = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    this.storage = storage;
  }
  async logAudit(actorId, action, entityType, entityId, previousValue, newValue, note) {
    await this.admin.from("audit_logs").insert({
      actor_id: actorId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      previous_value: previousValue,
      new_value: newValue,
      note: note ?? null
    });
  }
  async verifySchemaReady() {
    const probes = [
      { table: "classes", columns: "id, name, invite_code, academic_year, timezone" },
      { table: "students", columns: "id, auth_user_id, class_id, display_name, roll_number, email, role, status" },
      { table: "subjects", columns: "id, class_id, name, short_name, code, sort_order, is_active" },
      { table: "tasks", columns: "id, class_id, subject_id, academic_date, title, status" },
      { table: "submissions", columns: "id, task_id, contributor_id, academic_date, is_hidden" },
      { table: "submission_pages", columns: "id, submission_id, page_number, storage_path" },
      { table: "notebook_page_selections", columns: "id, task_id, slot_number, slot_status" },
      { table: "daily_pdf_archives", columns: "id, class_id, pdf_type, storage_path" }
    ];
    const timeoutPromise = new Promise(
      (resolve) => setTimeout(() => resolve({ ok: false, reason: "Database connection check timed out (2500ms)." }), 2500)
    );
    const checkPromise = (async () => {
      try {
        const results = await Promise.all(
          probes.map(async (probe) => {
            const { error } = await this.admin.from(probe.table).select(probe.columns).limit(1);
            if (error) {
              return `Supabase table "${probe.table}" is missing required columns (${error.message}). Run supabase/migrations/0001_initial_schema.sql in Supabase SQL Editor.`;
            }
            return null;
          })
        );
        const failedReason = results.find(Boolean);
        if (failedReason) {
          return { ok: false, reason: failedReason };
        }
        const { data: clsRows } = await this.admin.from("classes").select("id").limit(1);
        if (!clsRows || clsRows.length === 0) {
          return {
            ok: false,
            reason: "Class 5E seed row not found in Supabase. Run supabase/migrations/0001_initial_schema.sql in Supabase SQL Editor."
          };
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: err?.message || "Database query failed" };
      }
    })();
    return Promise.race([checkPromise, timeoutPromise]);
  }
  async upsertSupabaseAuthUser(email, password, metadata) {
    const normalizedEmail = email.trim().toLowerCase();
    const { data: created, error: createErr } = await this.admin.auth.admin.createUser({
      email: normalizedEmail,
      password,
      email_confirm: true,
      user_metadata: metadata
    });
    if (!createErr && created?.user) {
      return created.user.id;
    }
    const errMsg = (createErr?.message || "").toLowerCase();
    if (errMsg.includes("already") || errMsg.includes("exists") || errMsg.includes("registered")) {
      const { data: listed, error: listErr } = await this.admin.auth.admin.listUsers({
        page: 1,
        perPage: 1e3
      });
      if (listErr) {
        throw new Error(`Unable to look up existing auth account: ${listErr.message}`);
      }
      const existing = (listed?.users || []).find(
        (u) => (u.email || "").trim().toLowerCase() === normalizedEmail
      );
      if (!existing) {
        throw new Error(createErr?.message || "Auth user already exists but could not be located.");
      }
      const { error: updateErr } = await this.admin.auth.admin.updateUserById(existing.id, {
        password,
        email_confirm: true,
        user_metadata: metadata
      });
      if (updateErr) {
        throw new Error(`Failed to reset existing auth account password: ${updateErr.message}`);
      }
      return existing.id;
    }
    throw new Error(createErr?.message || "Failed to provision Supabase auth user");
  }
  async syncEnvOwnerIfConfigured() {
    const cls = await this.getClassRecord();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const configuredInvite = process.env.CLASS_INVITE_CODE?.trim() || "KVS5E-NX26";
    if (cls.name !== "Class 5E" || process.env.CLASS_INVITE_CODE?.trim() && cls.invite_code !== configuredInvite) {
      await this.admin.from("classes").update({ name: "Class 5E", invite_code: configuredInvite, updated_at: now }).eq("id", cls.id);
    }
    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD?.trim() || "n7905752147#na";
    const ownerEmail = (process.env.OWNER_EMAIL?.trim() || "classwork.admin@gmail.com").toLowerCase();
    const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || "Nishant singh";
    const authUserId = await this.upsertSupabaseAuthUser(ownerEmail, ownerPassword, {
      display_name: displayName,
      role: "owner"
    });
    const { data: existingOwner } = await this.admin.from("students").select("id, email").eq("role", "owner").limit(1).maybeSingle();
    if (existingOwner) {
      if ((existingOwner.email || "").toLowerCase() !== ownerEmail) {
        await this.admin.from("students").update({ email: null, updated_at: now }).ilike("email", ownerEmail).neq("id", existingOwner.id);
      }
      await this.admin.from("students").update({
        auth_user_id: authUserId,
        display_name: displayName,
        email: ownerEmail,
        roll_number: "OWNER",
        status: "approved",
        updated_at: now
      }).eq("id", existingOwner.id);
      return;
    }
    const { data: existingByEmail } = await this.admin.from("students").select("id").ilike("email", ownerEmail).limit(1).maybeSingle();
    if (existingByEmail) {
      await this.admin.from("students").update({
        auth_user_id: authUserId,
        display_name: displayName,
        email: ownerEmail,
        roll_number: "OWNER",
        role: "owner",
        status: "approved",
        updated_at: now
      }).eq("id", existingByEmail.id);
    } else {
      await this.admin.from("students").insert({
        auth_user_id: authUserId,
        class_id: cls.id,
        display_name: displayName,
        roll_number: "OWNER",
        email: ownerEmail,
        role: "owner",
        status: "approved"
      });
    }
  }
  async getInfrastructureStatus() {
    const firebaseProjectId = getConfiguredFirebaseProjectId();
    return {
      mode: "supabase",
      supabaseConfigured: true,
      supabaseSchemaPending: false,
      supabaseSchemaMessage: null,
      firebaseConfigured: Boolean(firebaseProjectId),
      firebaseProjectId,
      missingEnvVars: [],
      ownerBootstrapped: await this.hasOwnerAccount(),
      timezone: "Asia/Kolkata"
    };
  }
  async getClassRecord() {
    const { data, error } = await this.admin.from("classes").select("*").order("created_at", { ascending: true }).limit(1).single();
    if (error || !data) {
      throw new Error(
        `Class 5E record not found in Supabase. Run supabase/migrations/0001_initial_schema.sql first. (${error?.message ?? ""})`
      );
    }
    const row = data;
    return {
      id: String(row.id),
      name: String(row.name || "Class 5E"),
      description: row.description ? String(row.description) : null,
      invite_code: String(row.invite_code || process.env.CLASS_INVITE_CODE?.trim() || "KVS5E-NX26"),
      academic_year: String(row.academic_year || "2026-27"),
      timezone: String(row.timezone || "Asia/Kolkata"),
      created_at: String(row.created_at || (/* @__PURE__ */ new Date()).toISOString()),
      updated_at: String(row.updated_at || (/* @__PURE__ */ new Date()).toISOString())
    };
  }
  async updateClassSettings(actorId, updates) {
    const prev = await this.getClassRecord();
    const { data, error } = await this.admin.from("classes").update({
      description: updates.description !== void 0 ? updates.description : prev.description,
      academic_year: updates.academic_year?.trim() || prev.academic_year,
      invite_code: updates.invite_code?.trim() || prev.invite_code,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("id", prev.id).select("*").single();
    if (error || !data) throw new Error(error?.message || "Failed to update class settings");
    await this.logAudit(
      actorId,
      "class_settings_updated",
      "classes",
      prev.id,
      { academic_year: prev.academic_year },
      { academic_year: data.academic_year, invite_code_changed: prev.invite_code !== data.invite_code }
    );
    return data;
  }
  async hasOwnerAccount() {
    const { data } = await this.admin.from("students").select("id").eq("role", "owner").limit(1);
    return Boolean(data && data.length > 0);
  }
  async bootstrapOwner(input) {
    if (await this.hasOwnerAccount()) {
      throw new Error("Platform owner account is already configured. Please sign in with your owner email and password.");
    }
    const cls = await this.getClassRecord();
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim() || "Nishant singh";
    const inviteCode = input.inviteCode.trim() || "KVS5E-NX26";
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const authUserId = await this.upsertSupabaseAuthUser(email, input.password, {
      display_name: displayName,
      role: "owner"
    });
    await this.admin.from("classes").update({ name: "Class 5E", invite_code: inviteCode, updated_at: now }).eq("id", cls.id);
    const { data: existingByEmail } = await this.admin.from("students").select("id").ilike("email", email).limit(1).maybeSingle();
    let profile = null;
    let profErr = null;
    if (existingByEmail) {
      const updated = await this.admin.from("students").update({
        auth_user_id: authUserId,
        display_name: displayName,
        roll_number: "OWNER",
        email,
        role: "owner",
        status: "approved",
        updated_at: now
      }).eq("id", existingByEmail.id).select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").single();
      profile = updated.data ?? null;
      profErr = updated.error;
    } else {
      const inserted = await this.admin.from("students").insert({
        auth_user_id: authUserId,
        class_id: cls.id,
        display_name: displayName,
        roll_number: "OWNER",
        email,
        role: "owner",
        status: "approved"
      }).select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").single();
      profile = inserted.data ?? null;
      profErr = inserted.error;
    }
    if (profErr || !profile) {
      throw new Error(profErr?.message || "Failed to create owner profile");
    }
    await this.logAudit(String(profile.id), "owner_bootstrapped", "students", String(profile.id), null, {
      display_name: profile.display_name,
      email
    });
    return profile;
  }
  async registerStudent(input) {
    const cls = await this.getClassRecord();
    if (cls.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error("Invalid class invite code. Ask the Class 5 archive owner for the current code.");
    }
    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === "OWNER") throw new Error('Roll number "OWNER" is reserved.');
    const { data: dup } = await this.admin.from("students").select("id").eq("class_id", cls.id).ilike("roll_number", normalizedRoll).limit(1);
    if (dup && dup.length > 0) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5.`);
    }
    const internalEmail = syntheticStudentEmail(normalizedRoll);
    const { data: authData, error: authErr } = await this.admin.auth.admin.createUser({
      email: internalEmail,
      password: input.password,
      email_confirm: true,
      user_metadata: { display_name: input.displayName.trim(), roll_number: normalizedRoll }
    });
    if (authErr || !authData.user) {
      throw new Error(authErr?.message || "Failed to create student authentication record");
    }
    const { data: profile, error: profErr } = await this.admin.from("students").insert({
      auth_user_id: authData.user.id,
      class_id: cls.id,
      display_name: input.displayName.trim(),
      roll_number: normalizedRoll,
      email: internalEmail,
      role: "student",
      status: "pending"
    }).select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").single();
    if (profErr || !profile) {
      await this.admin.auth.admin.deleteUser(authData.user.id);
      throw new Error(profErr?.message || "Failed to register student profile");
    }
    return profile;
  }
  async authenticateUser(identifier, password) {
    try {
      const trimmed = identifier.trim();
      const selectCols = "id, class_id, display_name, roll_number, email, role, status, created_at, updated_at";
      let found = null;
      if (trimmed.includes("@")) {
        const { data } = await this.admin.from("students").select(selectCols).ilike("email", trimmed).limit(1).maybeSingle();
        found = data ?? null;
      } else {
        const { data } = await this.admin.from("students").select(selectCols).ilike("roll_number", trimmed).limit(1).maybeSingle();
        found = data ?? null;
      }
      if (!found || !found.email) return null;
      const { data: authRes, error } = await this.anon.auth.signInWithPassword({
        email: String(found.email),
        password
      });
      if (error || !authRes.user) return null;
      return found;
    } catch (err) {
      console.error("[Sangrah Supabase authenticateUser Error]:", err);
      return null;
    }
  }
  async changePassword(userId, currentPassword, newPassword) {
    const { data: row, error } = await this.admin.from("students").select("id, auth_user_id, email, role").eq("id", userId).maybeSingle();
    if (error || !row || !row.email || !row.auth_user_id) {
      throw new Error("Password login is not linked to this account.");
    }
    const { error: verifyErr } = await this.anon.auth.signInWithPassword({
      email: String(row.email),
      password: currentPassword
    });
    if (verifyErr) {
      throw new Error("Current password is incorrect.");
    }
    const minLength = row.role === "owner" ? 8 : 6;
    if (newPassword.length < minLength) {
      throw new Error(`New password must be at least ${minLength} characters long.`);
    }
    const { error: updateErr } = await this.admin.auth.admin.updateUserById(String(row.auth_user_id), {
      password: newPassword
    });
    if (updateErr) {
      throw new Error(updateErr.message || "Failed to update password.");
    }
    await this.logAudit(userId, "password_changed", "students", userId, null, { role: row.role });
  }
  async findOrLinkFirebaseUser(input) {
    const uid = input.firebaseUid.trim();
    const { data: byUid } = await this.admin.from("students").select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").eq("firebase_uid", uid).limit(1).maybeSingle();
    if (byUid) return byUid;
    const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
    if (normalizedEmail) {
      const { data: byEmail } = await this.admin.from("students").select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").ilike("email", normalizedEmail).limit(1).maybeSingle();
      if (byEmail) {
        await this.admin.from("students").update({ firebase_uid: uid, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", byEmail.id);
        return byEmail;
      }
      const configuredOwnerEmail = (process.env.OWNER_EMAIL || "").trim().toLowerCase();
      if (configuredOwnerEmail && configuredOwnerEmail === normalizedEmail && !await this.hasOwnerAccount()) {
        const cls = await this.getClassRecord();
        const ownerName = (process.env.OWNER_DISPLAY_NAME || input.name || "Archive Owner").trim();
        const { data: created, error } = await this.admin.from("students").insert({
          class_id: cls.id,
          firebase_uid: uid,
          display_name: ownerName,
          roll_number: "OWNER",
          email: normalizedEmail,
          role: "owner",
          status: "approved"
        }).select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").single();
        if (!error && created) {
          await this.logAudit(created.id, "owner_bootstrapped_firebase", "students", created.id, null, {
            display_name: created.display_name,
            email: normalizedEmail
          });
          return created;
        }
      }
    }
    return null;
  }
  async registerFirebaseStudent(input) {
    const cls = await this.getClassRecord();
    if (cls.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error("Invalid class invite code. Ask the Class 5E archive owner for the current code.");
    }
    const uid = input.firebaseUid.trim();
    const existingByUid = await this.findOrLinkFirebaseUser({
      firebaseUid: uid,
      email: input.email,
      name: input.displayName
    });
    if (existingByUid) return existingByUid;
    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === "OWNER") throw new Error('Roll number "OWNER" is reserved.');
    const { data: dup } = await this.admin.from("students").select("id").eq("class_id", cls.id).ilike("roll_number", normalizedRoll).limit(1);
    if (dup && dup.length > 0) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5E.`);
    }
    const emailVal = input.email ? input.email.trim().toLowerCase() : syntheticStudentEmail(normalizedRoll);
    const { data: profile, error: profErr } = await this.admin.from("students").insert({
      class_id: cls.id,
      firebase_uid: uid,
      display_name: input.displayName.trim(),
      roll_number: normalizedRoll,
      email: emailVal,
      role: "student",
      status: "pending"
    }).select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").single();
    if (profErr || !profile) {
      throw new Error(profErr?.message || "Failed to register Firebase student profile");
    }
    return profile;
  }
  async getStudentById(id) {
    const { data } = await this.admin.from("students").select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").eq("id", id).maybeSingle();
    return data || null;
  }
  async listStudents() {
    const { data, error } = await this.admin.from("students").select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").order("roll_number", { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  }
  async updateStudentByOwner(actorId, studentId, updates) {
    const prev = await this.getStudentById(studentId);
    if (!prev) throw new Error("Student not found");
    if (prev.role === "owner" && updates.status && updates.status !== "approved") {
      throw new Error("The sole owner account cannot be suspended.");
    }
    const { data, error } = await this.admin.from("students").update({
      display_name: updates.display_name?.trim() || prev.display_name,
      roll_number: updates.roll_number?.trim().toUpperCase() || prev.roll_number,
      status: prev.role === "owner" ? "approved" : updates.status || prev.status,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("id", studentId).select("id, class_id, display_name, roll_number, email, role, status, created_at, updated_at").single();
    if (error || !data) throw new Error(error?.message || "Failed to update student");
    await this.logAudit(
      actorId,
      prev.status !== data.status ? `student_${data.status}` : "student_updated",
      "students",
      studentId,
      { display_name: prev.display_name, roll_number: prev.roll_number, status: prev.status },
      { display_name: data.display_name, roll_number: data.roll_number, status: data.status }
    );
    return data;
  }
  async listSubjects() {
    const { data, error } = await this.admin.from("subjects").select("*").order("sort_order", { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  }
  async updateSubjectByOwner(actorId, subjectId, updates) {
    const { data: prev } = await this.admin.from("subjects").select("*").eq("id", subjectId).single();
    if (!prev) throw new Error("Subject not found");
    const { data, error } = await this.admin.from("subjects").update({
      name: updates.name?.trim() || prev.name,
      short_name: updates.short_name?.trim() || prev.short_name,
      is_active: updates.is_active !== void 0 ? updates.is_active : prev.is_active
    }).eq("id", subjectId).select("*").single();
    if (error || !data) throw new Error(error?.message || "Failed to update subject");
    await this.logAudit(actorId, "subject_updated", "subjects", subjectId, prev, data);
    return data;
  }
  async getDashboardSummary(selectedDate, isOwner) {
    const todayIst = getTodayIstDate();
    const subjects = await this.listSubjects();
    const allTasks = await this.listTasks({}, isOwner);
    const allSubmissions = await this.listSubmissions({ includeHidden: isOwner }, isOwner);
    const allPdfs = await this.listPdfArchives(isOwner);
    const reports = await this.listReports("", true);
    const students = await this.listStudents();
    const subjectStats = subjects.map((subj) => {
      const subTasks = allTasks.filter((t) => t.subject_id === subj.id);
      return {
        ...subj,
        dateTaskCount: subTasks.filter((t) => t.academic_date === selectedDate).length,
        totalTaskCount: subTasks.length,
        finalisedTaskCount: subTasks.filter((t) => t.status === "finalised").length,
        missingPagesCount: subTasks.reduce((sum, t) => sum + t.missing_pages_count, 0)
      };
    });
    const dateMap = /* @__PURE__ */ new Map();
    for (const t of allTasks) {
      const cur = dateMap.get(t.academic_date) ?? { task_count: 0, submission_count: 0 };
      cur.task_count += 1;
      cur.submission_count += t.submission_count;
      dateMap.set(t.academic_date, cur);
    }
    const recentDates = Array.from(dateMap.entries()).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 10).map(([academic_date, counts]) => ({ academic_date, ...counts }));
    return {
      selectedDate,
      todayIst,
      subjects: subjectStats,
      todayTaskCount: allTasks.filter((t) => t.academic_date === selectedDate).length,
      pendingReviewCount: allTasks.filter((t) => t.status !== "finalised").length,
      missingNotebookPagesCount: allTasks.reduce((sum, t) => sum + t.missing_pages_count, 0),
      openReportsCount: reports.filter((r) => r.status === "open").length,
      pendingStudentsCount: students.filter((s) => s.status === "pending").length,
      latestSubmissions: allSubmissions.slice(0, 6),
      recentPdfs: allPdfs.slice(0, 5),
      recentDates
    };
  }
  async listTasks(filters, isOwner) {
    let query = this.admin.from("tasks").select(
      `*,
         subject:subjects(name, short_name, code, sort_order),
         creator:students!tasks_created_by_fkey(display_name),
         submissions(id, contributor_id, is_hidden, submission_pages(id)),
         selections:notebook_page_selections(slot_status, selected_submission_page_id, include_in_compilation)`
    ).order("academic_date", { ascending: false }).order("created_at", { ascending: false });
    if (!filters.includeMerged) query = query.is("merged_into_task_id", null);
    if (filters.subjectId) query = query.eq("subject_id", filters.subjectId);
    if (filters.academicDate) query = query.eq("academic_date", filters.academicDate);
    if (filters.dateFrom) query = query.gte("academic_date", filters.dateFrom);
    if (filters.dateTo) query = query.lte("academic_date", filters.dateTo);
    if (filters.status) query = query.eq("status", filters.status);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    let mapped = (data ?? []).map((row) => {
      const subject = row.subject || {};
      const creator = row.creator || {};
      const subs = (row.submissions || []).filter(
        (s) => isOwner || !s.is_hidden
      );
      const sels = (row.selections || []).filter(
        (s) => s.include_in_compilation !== false
      );
      return {
        id: String(row.id),
        class_id: String(row.class_id),
        subject_id: String(row.subject_id),
        subject_name: String(subject.name ?? ""),
        subject_short_name: String(subject.short_name ?? ""),
        subject_code: String(subject.code ?? ""),
        academic_date: String(row.academic_date),
        title: String(row.title),
        chapter: row.chapter ? String(row.chapter) : null,
        exercise: row.exercise ? String(row.exercise) : null,
        page_numbers: row.page_numbers ? String(row.page_numbers) : null,
        question_numbers: row.question_numbers ? String(row.question_numbers) : null,
        instructions: row.instructions ? String(row.instructions) : null,
        status: row.status,
        expected_page_count: Number(row.expected_page_count ?? 1),
        created_by: String(row.created_by),
        created_by_name: String(creator.display_name ?? "Student"),
        finalised_by: row.finalised_by ? String(row.finalised_by) : null,
        finalised_at: row.finalised_at ? String(row.finalised_at) : null,
        merged_into_task_id: row.merged_into_task_id ? String(row.merged_into_task_id) : null,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
        submission_count: subs.length,
        total_pages_uploaded: subs.reduce(
          (sum, s) => sum + (s.submission_pages || []).length,
          0
        ),
        selected_pages_count: sels.filter((s) => Boolean(s.selected_submission_page_id)).length,
        missing_pages_count: sels.filter(
          (s) => s.slot_status === "missing" || s.slot_status === "needs_replacement" || !s.selected_submission_page_id
        ).length
      };
    });
    if (filters.contributorId) {
      const subs = await this.listSubmissions({ contributorId: filters.contributorId }, isOwner);
      const taskIds = new Set(subs.map((s) => s.task_id));
      mapped = mapped.filter((t) => taskIds.has(t.id));
    }
    if (filters.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      mapped = mapped.filter(
        (t) => t.title.toLowerCase().includes(q) || (t.chapter ?? "").toLowerCase().includes(q) || (t.exercise ?? "").toLowerCase().includes(q) || t.subject_name.toLowerCase().includes(q) || t.academic_date.includes(q)
      );
    }
    return mapped;
  }
  async ensureTaskSlots(taskId, minSlots) {
    const { data } = await this.admin.from("notebook_page_selections").select("slot_number").eq("task_id", taskId);
    const existing = new Set((data ?? []).map((d) => Number(d.slot_number)));
    const toInsert = [];
    for (let slot = 1; slot <= minSlots; slot++) {
      if (!existing.has(slot)) {
        toInsert.push({
          task_id: taskId,
          slot_number: slot,
          slot_status: "awaiting_review",
          include_in_compilation: true
        });
      }
    }
    if (toInsert.length > 0) {
      await this.admin.from("notebook_page_selections").insert(toInsert);
    }
  }
  async getTaskDetail(taskId, isOwner) {
    const list = await this.listTasks({ includeMerged: true }, isOwner);
    const task = list.find((t) => t.id === taskId);
    if (!task) return null;
    const submissions = (await this.listSubmissions({ includeHidden: isOwner }, isOwner)).filter(
      (s) => s.task_id === taskId
    );
    const maxPages = submissions.reduce((m, s) => Math.max(m, s.pages.length), 0);
    await this.ensureTaskSlots(taskId, Math.max(task.expected_page_count, maxPages, 1));
    const { data: selRows } = await this.admin.from("notebook_page_selections").select("*, selector:students!notebook_page_selections_selected_by_fkey(display_name)").eq("task_id", taskId).order("slot_number", { ascending: true });
    const { data: histRows } = await this.admin.from("page_version_history").select("*, changer:students!page_version_history_changed_by_fkey(display_name)").eq("task_id", taskId).order("created_at", { ascending: false });
    const pageById = /* @__PURE__ */ new Map();
    for (const sub of submissions) {
      for (const pg of sub.pages) pageById.set(pg.id, pg);
    }
    const histMap = /* @__PURE__ */ new Map();
    for (const h of histRows ?? []) {
      const selId = String(h.selection_id);
      const arr = histMap.get(selId) ?? [];
      arr.push({
        id: String(h.id),
        selection_id: selId,
        task_id: taskId,
        slot_number: Number(h.slot_number),
        previous_submission_page_id: h.previous_submission_page_id ? String(h.previous_submission_page_id) : null,
        new_submission_page_id: h.new_submission_page_id ? String(h.new_submission_page_id) : null,
        previous_rotation: Number(h.previous_rotation ?? 0),
        new_rotation: Number(h.new_rotation ?? 0),
        action_type: h.action_type,
        changed_by: String(h.changed_by),
        changed_by_name: String((h.changer || {}).display_name ?? "User"),
        reason: h.reason ? String(h.reason) : null,
        created_at: String(h.created_at)
      });
      histMap.set(selId, arr);
    }
    const selections = (selRows ?? []).map(
      (s) => {
        const slotNum = Number(s.slot_number);
        const selId = s.selected_submission_page_id ? String(s.selected_submission_page_id) : null;
        const slotMatching = [];
        const otherPages = [];
        for (const sub of submissions) {
          if (sub.is_hidden) continue;
          for (const pg of sub.pages) {
            if (pg.page_number === slotNum) slotMatching.push(pg);
            else otherPages.push(pg);
          }
        }
        const alternatives = [...slotMatching, ...otherPages];
        return {
          id: String(s.id),
          task_id: taskId,
          slot_number: slotNum,
          selected_submission_page_id: selId,
          rotation_override: Number(s.rotation_override ?? 0),
          slot_status: deriveEffectiveSlotStatus({
            selectedPageId: selId,
            alternativesCount: slotMatching.length || alternatives.length,
            currentStatus: s.slot_status,
            includeInCompilation: Boolean(s.include_in_compilation),
            taskFinalised: task.status === "finalised"
          }),
          include_in_compilation: Boolean(s.include_in_compilation),
          selected_by: s.selected_by ? String(s.selected_by) : null,
          selected_by_name: s.selector ? String(s.selector.display_name ?? "") : null,
          note: s.note ? String(s.note) : null,
          updated_at: String(s.updated_at),
          selected_page: selId ? pageById.get(selId) ?? null : null,
          alternatives,
          version_history: histMap.get(String(s.id)) ?? []
        };
      }
    );
    return { ...task, submissions, selections };
  }
  async createTask(input) {
    const { data, error } = await this.admin.from("tasks").insert({
      class_id: input.classId,
      subject_id: input.subjectId,
      academic_date: input.academicDate,
      title: input.title.trim(),
      chapter: input.chapter?.trim() || null,
      exercise: input.exercise?.trim() || null,
      page_numbers: input.pageNumbers?.trim() || null,
      question_numbers: input.questionNumbers?.trim() || null,
      instructions: input.instructions?.trim() || null,
      expected_page_count: Math.max(1, input.expectedPageCount || 1),
      created_by: input.createdBy
    }).select("id").single();
    if (error || !data) throw new Error(error?.message || "Failed to create task");
    await this.ensureTaskSlots(data.id, Math.max(1, input.expectedPageCount || 1));
    return await this.getTaskDetail(data.id, true);
  }
  async updateTaskByOwner(actorId, taskId, updates) {
    const prev = await this.getTaskDetail(taskId, true);
    if (!prev) throw new Error("Task not found");
    const nextDate = updates.academic_date || prev.academic_date;
    const { error } = await this.admin.from("tasks").update({
      academic_date: nextDate,
      title: updates.title?.trim() || prev.title,
      subject_id: updates.subject_id || prev.subject_id,
      chapter: updates.chapter !== void 0 ? updates.chapter : prev.chapter,
      exercise: updates.exercise !== void 0 ? updates.exercise : prev.exercise,
      page_numbers: updates.page_numbers !== void 0 ? updates.page_numbers : prev.page_numbers,
      question_numbers: updates.question_numbers !== void 0 ? updates.question_numbers : prev.question_numbers,
      instructions: updates.instructions !== void 0 ? updates.instructions : prev.instructions,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("id", taskId);
    if (error) throw new Error(error.message);
    await this.logAudit(
      actorId,
      nextDate !== prev.academic_date ? "task_academic_date_changed" : "task_updated",
      "tasks",
      taskId,
      { academic_date: prev.academic_date, title: prev.title },
      { academic_date: nextDate, title: updates.title?.trim() || prev.title },
      updates.date_change_reason ?? null
    );
    return await this.getTaskDetail(taskId, true);
  }
  async mergeTasksByOwner(actorId, sourceTaskId, targetTaskId, reason) {
    if (sourceTaskId === targetTaskId) throw new Error("Cannot merge a task into itself.");
    await this.admin.from("submissions").update({ task_id: targetTaskId }).eq("task_id", sourceTaskId);
    await this.admin.from("reports").update({ task_id: targetTaskId }).eq("task_id", sourceTaskId);
    await this.admin.from("tasks").update({ merged_into_task_id: targetTaskId, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", sourceTaskId);
    await this.logAudit(
      actorId,
      "tasks_merged",
      "tasks",
      targetTaskId,
      { source_task_id: sourceTaskId },
      { target_task_id: targetTaskId },
      reason ?? null
    );
    return await this.getTaskDetail(targetTaskId, true);
  }
  async finaliseTaskByOwner(actorId, taskId, finalised) {
    const task = await this.getTaskDetail(taskId, true);
    if (!task) throw new Error("Task not found");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (finalised) {
      const check = checkTaskFinalisationEligibility(task.selections ?? []);
      if (!check.canFinalise) throw new Error(check.reason || "Task cannot be finalised yet.");
      await this.admin.from("tasks").update({ status: "finalised", finalised_by: actorId, finalised_at: now, updated_at: now }).eq("id", taskId);
      await this.admin.from("notebook_page_selections").update({ slot_status: "finalised", updated_at: now }).eq("task_id", taskId).eq("include_in_compilation", true).not("selected_submission_page_id", "is", null);
      await this.logAudit(actorId, "task_finalised", "tasks", taskId, { status: task.status }, { status: "finalised" });
    } else {
      await this.admin.from("tasks").update({ status: "in_progress", finalised_by: null, finalised_at: null, updated_at: now }).eq("id", taskId);
      await this.admin.from("notebook_page_selections").update({ slot_status: "selected", updated_at: now }).eq("task_id", taskId).eq("slot_status", "finalised");
      await this.logAudit(actorId, "task_reopened", "tasks", taskId, { status: "finalised" }, { status: "in_progress" });
    }
    return await this.getTaskDetail(taskId, true);
  }
  async createSubmission(input) {
    if (!input.confirmationChecked) throw new Error("Confirmation checkbox is required.");
    const { data: sub, error } = await this.admin.from("submissions").insert({
      task_id: input.taskId,
      contributor_id: input.contributorId,
      academic_date: input.academicDate,
      notes: input.notes?.trim() || null,
      confirmation_checked: true
    }).select("id").single();
    if (error || !sub) throw new Error(error?.message || "Failed to create submission");
    const { error: pageErr } = await this.admin.from("submission_pages").insert(
      input.pages.map((p) => ({
        submission_id: sub.id,
        page_number: p.pageNumber,
        storage_bucket: p.storageBucket,
        storage_path: p.storagePath,
        original_filename: p.originalFilename,
        mime_type: p.mimeType,
        file_size_bytes: p.fileSizeBytes,
        width: p.width,
        height: p.height,
        rotation: normalizeRotation(p.rotation)
      }))
    );
    if (pageErr) throw new Error(pageErr.message);
    await this.ensureTaskSlots(input.taskId, input.pages.length);
    const list = await this.listSubmissions({ includeHidden: true }, true);
    return list.find((s) => s.id === sub.id);
  }
  async listSubmissions(filters, isOwner) {
    let query = this.admin.from("submissions").select(
      `*,
         contributor:students!submissions_contributor_id_fkey(display_name, roll_number),
         task:tasks!submissions_task_id_fkey(title, subject_id, academic_date, merged_into_task_id, subject:subjects(name, short_name)),
         pages:submission_pages(*)`
    ).order("submitted_at", { ascending: false });
    if (!isOwner || !filters.includeHidden) query = query.eq("is_hidden", false);
    if (filters.contributorId) query = query.eq("contributor_id", filters.contributorId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const hydrated = [];
    for (const row of data ?? []) {
      const task = row.task || {};
      if (task.merged_into_task_id) continue;
      if (filters.subjectId && task.subject_id !== filters.subjectId) continue;
      if (filters.academicDate && task.academic_date !== filters.academicDate) continue;
      if (filters.dateFrom && String(task.academic_date) < filters.dateFrom) continue;
      if (filters.dateTo && String(task.academic_date) > filters.dateTo) continue;
      const contributor = row.contributor || {};
      const subject = task.subject || {};
      if (filters.search?.trim()) {
        const q = filters.search.trim().toLowerCase();
        const hay = `${task.title ?? ""} ${subject.name ?? ""} ${contributor.display_name ?? ""} ${task.academic_date ?? ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const rawPages = (row.pages || []).sort(
        (a, b) => Number(a.page_number) - Number(b.page_number)
      );
      const pages = await Promise.all(
        rawPages.map(async (p) => ({
          id: String(p.id),
          submission_id: String(p.submission_id),
          page_number: Number(p.page_number),
          storage_bucket: String(p.storage_bucket),
          storage_path: String(p.storage_path),
          original_filename: String(p.original_filename),
          mime_type: String(p.mime_type),
          file_size_bytes: Number(p.file_size_bytes),
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          rotation: Number(p.rotation ?? 0),
          created_at: String(p.created_at),
          signed_url: await this.storage.getSignedUrl("notebook-pages", String(p.storage_path), 3600),
          contributor_id: String(row.contributor_id),
          contributor_name: String(contributor.display_name ?? ""),
          contributor_roll: String(contributor.roll_number ?? ""),
          submitted_at: String(row.submitted_at)
        }))
      );
      hydrated.push({
        id: String(row.id),
        task_id: String(row.task_id),
        contributor_id: String(row.contributor_id),
        contributor_name: String(contributor.display_name ?? ""),
        contributor_roll: String(contributor.roll_number ?? ""),
        academic_date: String(row.academic_date),
        notes: row.notes ? String(row.notes) : null,
        confirmation_checked: Boolean(row.confirmation_checked),
        is_hidden: Boolean(row.is_hidden),
        hidden_reason: row.hidden_reason ? String(row.hidden_reason) : null,
        submitted_at: String(row.submitted_at),
        pages,
        task_title: task.title ? String(task.title) : void 0,
        subject_id: task.subject_id ? String(task.subject_id) : void 0,
        subject_name: subject.name ? String(subject.name) : void 0,
        subject_short_name: subject.short_name ? String(subject.short_name) : void 0
      });
    }
    return hydrated;
  }
  async moderateSubmissionByOwner(actorId, submissionId, updates) {
    await this.admin.from("submissions").update({ is_hidden: updates.is_hidden, hidden_reason: updates.hidden_reason?.trim() || null }).eq("id", submissionId);
    await this.logAudit(
      actorId,
      updates.is_hidden ? "submission_hidden" : "submission_restored",
      "submissions",
      submissionId,
      null,
      updates
    );
    const all = await this.listSubmissions({ includeHidden: true }, true);
    return all.find((s) => s.id === submissionId);
  }
  async deleteSubmissionByOwner(actorId, submissionId, reason) {
    const { data: pages } = await this.admin.from("submission_pages").select("storage_path").eq("submission_id", submissionId);
    await this.admin.from("submissions").delete().eq("id", submissionId);
    for (const p of pages ?? []) {
      await this.storage.deleteObject("notebook-pages", String(p.storage_path)).catch(() => {
      });
    }
    await this.logAudit(actorId, "submission_deleted", "submissions", submissionId, null, null, reason ?? null);
  }
  async selectNotebookPage(actorId, actorRole, taskId, slotNumber, input) {
    await this.ensureTaskSlots(taskId, slotNumber);
    const { data: current, error } = await this.admin.from("notebook_page_selections").select("*").eq("task_id", taskId).eq("slot_number", slotNumber).single();
    if (error || !current) throw new Error("Notebook page slot not found");
    if (actorRole !== "owner") {
      await this.admin.from("page_version_history").insert({
        selection_id: current.id,
        task_id: taskId,
        slot_number: slotNumber,
        previous_submission_page_id: current.selected_submission_page_id,
        new_submission_page_id: input.submissionPageId,
        previous_rotation: current.rotation_override,
        new_rotation: current.rotation_override,
        action_type: "student_suggestion",
        changed_by: actorId,
        reason: input.reason?.trim() || "Suggested clearer alternative page"
      });
      const detail2 = await this.getTaskDetail(taskId, false);
      return detail2.selections.find((s) => s.slot_number === slotNumber);
    }
    const nextPageId = input.submissionPageId !== void 0 ? input.submissionPageId : current.selected_submission_page_id;
    const nextRotation = input.rotationOverride !== void 0 ? normalizeRotation(input.rotationOverride) : Number(current.rotation_override ?? 0);
    const nextInclude = input.includeInCompilation !== void 0 ? input.includeInCompilation : Boolean(current.include_in_compilation);
    const nextStatus = input.slotStatus ?? (!nextInclude ? "awaiting_review" : nextPageId ? "selected" : "missing");
    await this.admin.from("notebook_page_selections").update({
      selected_submission_page_id: nextPageId,
      rotation_override: nextRotation,
      slot_status: nextStatus,
      include_in_compilation: nextInclude,
      selected_by: actorId,
      note: input.note !== void 0 ? input.note : current.note,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("id", current.id);
    const actionType = input.actionType ?? (current.selected_submission_page_id ? "replace" : "select");
    await this.admin.from("page_version_history").insert({
      selection_id: current.id,
      task_id: taskId,
      slot_number: slotNumber,
      previous_submission_page_id: current.selected_submission_page_id,
      new_submission_page_id: nextPageId,
      previous_rotation: current.rotation_override,
      new_rotation: nextRotation,
      action_type: actionType,
      changed_by: actorId,
      reason: input.reason?.trim() || null
    });
    await this.logAudit(
      actorId,
      `notebook_page_${actionType}`,
      "notebook_page_selections",
      current.id,
      { selected_submission_page_id: current.selected_submission_page_id },
      { selected_submission_page_id: nextPageId, slot_status: nextStatus },
      input.reason ?? null
    );
    const detail = await this.getTaskDetail(taskId, true);
    return detail.selections.find((s) => s.slot_number === slotNumber);
  }
  async addNotebookSlot(actorId, taskId, note) {
    const { data } = await this.admin.from("notebook_page_selections").select("slot_number").eq("task_id", taskId).order("slot_number", { ascending: false }).limit(1);
    const nextSlot = (data && data[0] ? Number(data[0].slot_number) : 0) + 1;
    await this.admin.from("notebook_page_selections").insert({
      task_id: taskId,
      slot_number: nextSlot,
      slot_status: "missing",
      include_in_compilation: true,
      selected_by: actorId,
      note: note?.trim() || "Missing page slot added by owner"
    });
    await this.admin.from("tasks").update({ expected_page_count: nextSlot }).eq("id", taskId);
    const detail = await this.getTaskDetail(taskId, true);
    return detail.selections.find((s) => s.slot_number === nextSlot);
  }
  async reorderNotebookSlots(actorId, taskId, orderedSelectionIds) {
    for (let i = 0; i < orderedSelectionIds.length; i++) {
      await this.admin.from("notebook_page_selections").update({ slot_number: 1e3 + i + 1 }).eq("id", orderedSelectionIds[i]).eq("task_id", taskId);
    }
    for (let i = 0; i < orderedSelectionIds.length; i++) {
      await this.admin.from("notebook_page_selections").update({ slot_number: i + 1, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", orderedSelectionIds[i]).eq("task_id", taskId);
    }
    await this.logAudit(actorId, "notebook_slots_reordered", "tasks", taskId, null, {
      ordered_selection_ids: orderedSelectionIds
    });
    const detail = await this.getTaskDetail(taskId, true);
    return detail?.selections ?? [];
  }
  async restorePageVersion(actorId, versionHistoryId, reason) {
    const { data: hist } = await this.admin.from("page_version_history").select("*").eq("id", versionHistoryId).single();
    if (!hist) throw new Error("Version history entry not found");
    return this.selectNotebookPage(actorId, "owner", hist.task_id, hist.slot_number, {
      submissionPageId: hist.previous_submission_page_id,
      rotationOverride: hist.previous_rotation,
      slotStatus: hist.previous_submission_page_id ? "selected" : "missing",
      includeInCompilation: true,
      actionType: "restore",
      reason: reason?.trim() || "Restored from version history"
    });
  }
  async createReport(input) {
    const { data, error } = await this.admin.from("reports").insert({
      task_id: input.taskId,
      submission_id: input.submissionId,
      submission_page_id: input.submissionPageId ?? null,
      reported_by: input.reportedBy,
      reason_category: input.reasonCategory,
      details: input.details.trim()
    }).select("id").single();
    if (error || !data) throw new Error(error?.message || "Failed to submit report");
    const list = await this.listReports(input.reportedBy, true);
    return list.find((r) => r.id === data.id);
  }
  async listReports(requesterId, isOwner) {
    let query = this.admin.from("reports").select(
      `*, task:tasks(title, subject:subjects(name)), reporter:students!reports_reported_by_fkey(display_name)`
    ).order("created_at", { ascending: false });
    if (!isOwner) query = query.eq("reported_by", requesterId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => {
      const task = r.task || {};
      const subject = task.subject || {};
      const reporter = r.reporter || {};
      return {
        id: String(r.id),
        task_id: String(r.task_id),
        task_title: String(task.title ?? ""),
        subject_name: String(subject.name ?? ""),
        submission_id: String(r.submission_id),
        submission_page_id: r.submission_page_id ? String(r.submission_page_id) : null,
        reported_by: String(r.reported_by),
        reported_by_name: String(reporter.display_name ?? ""),
        reason_category: r.reason_category,
        details: String(r.details),
        status: r.status,
        owner_note: r.owner_note ? String(r.owner_note) : null,
        reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
        reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
        created_at: String(r.created_at)
      };
    });
  }
  async reviewReportByOwner(actorId, reportId, updates) {
    await this.admin.from("reports").update({
      status: updates.status,
      owner_note: updates.owner_note?.trim() || null,
      reviewed_by: actorId,
      reviewed_at: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("id", reportId);
    await this.logAudit(actorId, "report_reviewed", "reports", reportId, null, updates);
    const list = await this.listReports(actorId, true);
    return list.find((r) => r.id === reportId);
  }
  async buildPdfCompilationPayload(params) {
    const cls = await this.getClassRecord();
    const subjects = await this.listSubjects();
    const subjectMap = new Map(subjects.map((s) => [s.id, s]));
    let tasks = [];
    let title = "";
    let subjectName = null;
    let academicDate = null;
    if (params.pdfType === "daily_combined") {
      academicDate = params.academicDate || getTodayIstDate();
      tasks = await this.listTasks({ academicDate }, true);
      title = `Class 5 Daily Work \u2014 ${academicDate}`;
    } else if (params.pdfType === "subject_notebook") {
      if (!params.subjectId) throw new Error("Subject is required");
      const subj = subjectMap.get(params.subjectId);
      if (!subj) throw new Error("Subject not found");
      subjectName = subj.name;
      tasks = (await this.listTasks({ subjectId: params.subjectId }, true)).sort(
        (a, b) => a.academic_date.localeCompare(b.academic_date)
      );
      title = `Class 5 ${subj.short_name} Digital Notebook`;
    } else {
      tasks = (await this.listTasks({}, true)).sort((a, b) => {
        const sA = subjectMap.get(a.subject_id)?.sort_order ?? 99;
        const sB = subjectMap.get(b.subject_id)?.sort_order ?? 99;
        if (sA !== sB) return sA - sB;
        return a.academic_date.localeCompare(b.academic_date);
      });
      title = "Complete Class 5 Digital Notebook";
    }
    const existing = await this.listPdfArchives(true);
    const sameScope = existing.filter(
      (a) => a.pdf_type === params.pdfType && (a.academic_date ?? null) === (academicDate ?? null) && (a.subject_id ?? null) === (params.subjectId ?? null)
    );
    const nextVersionNumber = sameScope.reduce((m, a) => Math.max(m, a.version_number), 0) + 1;
    const entries = [];
    const warnings = [];
    let totalSelectedPages = 0;
    let totalMissingPages = 0;
    for (const summaryTask of tasks) {
      const detail = await this.getTaskDetail(summaryTask.id, true);
      if (!detail?.selections) continue;
      const pages = [];
      const missingSlots = [];
      for (const slot of detail.selections) {
        if (!slot.include_in_compilation) continue;
        if (!slot.selected_page || slot.slot_status === "missing") {
          missingSlots.push(slot.slot_number);
          totalMissingPages += 1;
          continue;
        }
        pages.push({
          slot_number: slot.slot_number,
          slot_status: slot.slot_status,
          rotation: normalizeRotation(slot.rotation_override || slot.selected_page.rotation),
          width: slot.selected_page.width || 1200,
          height: slot.selected_page.height || 1600,
          contributor_name: slot.selected_page.contributor_name || "Student",
          contributor_roll: slot.selected_page.contributor_roll || "",
          submitted_at: slot.selected_page.submitted_at || detail.created_at,
          signed_url: slot.selected_page.signed_url || "",
          mime_type: slot.selected_page.mime_type
        });
        totalSelectedPages += 1;
      }
      if (missingSlots.length > 0) {
        warnings.push(
          `${detail.subject_short_name} \xB7 "${detail.title}" has missing page slot(s): Page ${missingSlots.join(", ")}.`
        );
      }
      if (pages.length > 0) {
        entries.push({ task: detail, pages, missingSlots });
      }
    }
    return {
      pdfType: params.pdfType,
      title,
      className: cls.name,
      academicDate,
      subjectName,
      nextVersionNumber,
      generatedAtIst: formatIstTimestamp((/* @__PURE__ */ new Date()).toISOString()),
      entries,
      warnings,
      totalSelectedPages,
      totalMissingPages
    };
  }
  async savePublishedPdfArchive(input) {
    const cls = await this.getClassRecord();
    const existing = await this.listPdfArchives(true);
    const sameScope = existing.filter(
      (a) => a.pdf_type === input.pdfType && (a.academic_date ?? null) === (input.academicDate ?? null) && (a.subject_id ?? null) === (input.subjectId ?? null)
    );
    const versionNumber = sameScope.reduce((m, a) => Math.max(m, a.version_number), 0) + 1;
    const storagePath = `class5/${input.pdfType}_v${versionNumber}_${crypto5.randomUUID().slice(0, 8)}.pdf`;
    await this.storage.uploadObject("pdf-archives", storagePath, input.pdfBuffer, "application/pdf");
    for (const prev of sameScope.filter((a) => a.status === "published")) {
      await this.admin.from("daily_pdf_archives").update({ status: "archived" }).eq("id", prev.id);
    }
    const { data, error } = await this.admin.from("daily_pdf_archives").insert({
      class_id: cls.id,
      pdf_type: input.pdfType,
      subject_id: input.subjectId ?? null,
      academic_date: input.academicDate ?? null,
      title: input.title.trim(),
      version_number: versionNumber,
      status: "published",
      storage_bucket: "pdf-archives",
      storage_path: storagePath,
      file_size_bytes: input.pdfBuffer.length,
      page_count: input.pageCount,
      task_count: input.taskCount,
      missing_pages_count: input.missingPagesCount,
      generation_warnings: input.generationWarnings,
      generated_by: input.actorId
    }).select("id").single();
    if (error || !data) throw new Error(error?.message || "Failed to publish PDF archive");
    await this.logAudit(input.actorId, "pdf_published", "daily_pdf_archives", data.id, null, {
      title: input.title,
      version_number: versionNumber
    });
    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === data.id);
  }
  async listPdfArchives(isOwner) {
    let query = this.admin.from("daily_pdf_archives").select("*, subject:subjects(name), generator:students!daily_pdf_archives_generated_by_fkey(display_name)").order("published_at", { ascending: false });
    if (!isOwner) query = query.in("status", ["published", "archived"]);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return Promise.all(
      (data ?? []).map(async (r) => ({
        id: String(r.id),
        class_id: String(r.class_id),
        pdf_type: r.pdf_type,
        subject_id: r.subject_id ? String(r.subject_id) : null,
        subject_name: r.subject ? String(r.subject.name ?? "") : null,
        academic_date: r.academic_date ? String(r.academic_date) : null,
        title: String(r.title),
        version_number: Number(r.version_number),
        status: r.status,
        storage_bucket: String(r.storage_bucket),
        storage_path: String(r.storage_path),
        file_size_bytes: Number(r.file_size_bytes ?? 0),
        page_count: Number(r.page_count ?? 0),
        task_count: Number(r.task_count ?? 0),
        missing_pages_count: Number(r.missing_pages_count ?? 0),
        generation_warnings: Array.isArray(r.generation_warnings) ? r.generation_warnings : [],
        generated_by: String(r.generated_by),
        generated_by_name: String((r.generator || {}).display_name ?? ""),
        published_at: String(r.published_at),
        created_at: String(r.created_at),
        signed_url: await this.storage.getSignedUrl("pdf-archives", String(r.storage_path), 3600)
      }))
    );
  }
  async updatePdfArchiveStatus(actorId, archiveId, status) {
    await this.admin.from("daily_pdf_archives").update({ status }).eq("id", archiveId);
    await this.logAudit(actorId, "pdf_status_updated", "daily_pdf_archives", archiveId, null, { status });
    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === archiveId);
  }
  async listAuditLogs(limit = 100) {
    const { data, error } = await this.admin.from("audit_logs").select("*, actor:students!audit_logs_actor_id_fkey(display_name, role)").order("created_at", { ascending: false }).limit(Math.max(1, Math.min(300, limit)));
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => {
      const actor = r.actor || {};
      return {
        id: String(r.id),
        actor_id: String(r.actor_id),
        actor_name: String(actor.display_name ?? ""),
        actor_role: actor.role || "owner",
        action: String(r.action),
        entity_type: String(r.entity_type),
        entity_id: r.entity_id ? String(r.entity_id) : null,
        previous_value: r.previous_value ?? null,
        new_value: r.new_value ?? null,
        note: r.note ? String(r.note) : null,
        created_at: String(r.created_at)
      };
    });
  }
};

// server/db/index.ts
var cachedServices = null;
var initPromise = null;
function createFallbackRepository(storage, missingEnvVars, options) {
  if (isSqliteSupported()) {
    try {
      return new SqliteClassworkRepository(storage, missingEnvVars, void 0, options);
    } catch (err) {
      console.warn("[Sangrah] SQLite repository initialization error, using in-memory archive:", err);
    }
  }
  return new InMemoryClassworkRepository(storage, missingEnvVars, options);
}
async function initializeBackendServices() {
  try {
    const supabaseUrl = process.env.SUPABASE_URL?.trim();
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim();
    const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    const missingEnvVars = [];
    if (!supabaseUrl) missingEnvVars.push("SUPABASE_URL");
    if (!supabaseAnonKey) missingEnvVars.push("SUPABASE_ANON_KEY");
    if (!supabaseServiceRoleKey) missingEnvVars.push("SUPABASE_SERVICE_ROLE_KEY");
    if (missingEnvVars.length === 0 && supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey) {
      const adminClient = createClient2(supabaseUrl, supabaseServiceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false }
      });
      const storage2 = new SupabasePrivateStorageService(adminClient);
      const repo2 = new SupabaseClassworkRepository(
        supabaseUrl,
        supabaseAnonKey,
        supabaseServiceRoleKey,
        storage2
      );
      try {
        const schemaCheck = await repo2.verifySchemaReady();
        if (schemaCheck.ok) {
          await repo2.syncEnvOwnerIfConfigured();
          cachedServices = { repo: repo2, storage: storage2, mode: "supabase" };
          return cachedServices;
        }
        console.warn(
          `[Sangrah] Supabase credentials detected, but required database schema is not yet applied (${schemaCheck.reason}). Falling back cleanly to local/memory archive until schema migration is executed.`
        );
        const localStorage = new LocalPrivateStorageService();
        const localRepo = createFallbackRepository(localStorage, [], {
          supabaseSchemaPending: true,
          supabaseSchemaMessage: schemaCheck.reason ?? null
        });
        cachedServices = { repo: localRepo, storage: localStorage, mode: "local_sqlite" };
        return cachedServices;
      } catch (err) {
        const reason = err instanceof Error ? err.message : "Unable to connect to Supabase";
        console.warn(
          `[Sangrah] Supabase initialization check failed (${reason}). Falling back cleanly to local/memory archive.`
        );
        const localStorage = new LocalPrivateStorageService();
        const localRepo = createFallbackRepository(localStorage, [], {
          supabaseSchemaPending: true,
          supabaseSchemaMessage: reason
        });
        cachedServices = { repo: localRepo, storage: localStorage, mode: "local_sqlite" };
        return cachedServices;
      }
    }
    const storage = new LocalPrivateStorageService();
    const repo = createFallbackRepository(storage, missingEnvVars);
    cachedServices = { repo, storage, mode: "local_sqlite" };
    return cachedServices;
  } catch (fatalErr) {
    console.error("[Sangrah Fatal Backend Service Initialization Error]:", fatalErr);
    const storage = new LocalPrivateStorageService();
    const repo = new InMemoryClassworkRepository(storage, []);
    cachedServices = { repo, storage, mode: "local_sqlite" };
    return cachedServices;
  }
}
async function ensureBackendServices() {
  if (cachedServices) return cachedServices;
  if (!initPromise) {
    initPromise = initializeBackendServices().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}
function getBackendServices() {
  if (cachedServices) return cachedServices;
  const storage = new LocalPrivateStorageService();
  const repo = createFallbackRepository(storage, []);
  return { repo, storage, mode: "local_sqlite" };
}

// server/app.ts
var SESSION_COOKIE_NAME = "classwork_session";
var imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 12 * 1024 * 1024,
    // 12 MB per image
    files: 20
  },
  fileFilter: (_req, file, cb) => {
    const allowed = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(file.mimetype)) {
      cb(new Error("Only JPEG, PNG, and WebP images are supported."));
      return;
    }
    cb(null, true);
  }
});
var pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
    // 50 MB PDF cap
    files: 1
  },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype !== "application/pdf") {
      cb(new Error("Only valid PDF files can be published."));
      return;
    }
    cb(null, true);
  }
});
function setSessionCookie(req, res, token) {
  const isSecure = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${60 * 60 * 24 * 7}`
  ];
  if (isSecure) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}
function clearSessionCookie(req, res) {
  const isSecure = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0"
  ];
  if (isSecure) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}
async function resolveAuthUser(req) {
  const authHeader = req.headers.authorization;
  let token;
  let viaCookie = false;
  if (authHeader && authHeader.startsWith("Bearer ")) {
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
function verifyCsrfForCookieMutation(req, res, next) {
  if (req.authViaCookie && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase())) {
    const customHeader = req.headers["x-requested-with"];
    if (customHeader !== "Classwork-App") {
      res.status(403).json({ error: "Missing required CSRF protection header." });
      return;
    }
  }
  next();
}
function requireApproved(req, res, next) {
  if (!req.authUser) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  if (req.authUser.status !== "approved") {
    res.status(403).json({
      error: req.authUser.status === "pending" ? "Your student account is awaiting approval from the Class 5 owner." : "Your student account has been suspended by the Class 5 owner."
    });
    return;
  }
  next();
}
function requireOwner(req, res, next) {
  if (!req.authUser) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  if (req.authUser.role !== "owner" || req.authUser.status !== "approved") {
    res.status(403).json({ error: "Owner permissions are required for this action." });
    return;
  }
  next();
}
function extFromMime(mimeType) {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpg";
}
function createApiApp() {
  const app = express();
  app.use((req, _res, next) => {
    if (req.body !== void 0 || req.readableEnded || req.complete || req.readable === false) {
      if (req.body === void 0 || req.body === null) {
        req.body = {};
      } else if (typeof req.body === "string") {
        const trimmed = req.body.trim();
        if (trimmed.length > 0) {
          try {
            req.body = JSON.parse(trimmed);
          } catch {
          }
        } else {
          req.body = {};
        }
      } else if (Buffer.isBuffer(req.body)) {
        if (req.body.length > 0) {
          try {
            req.body = JSON.parse(req.body.toString("utf8"));
          } catch {
          }
        } else {
          req.body = {};
        }
      }
      req._body = true;
    }
    next();
  });
  app.use(express.json({ limit: "2mb" }));
  app.get(["/api", "/api/health", "/api/ping"], (_req, res) => {
    res.json({ ok: true, app: "\u0938\u0902\u0917\u094D\u0930\u0939 (Sangrah) Class 5E Archive", status: "online" });
  });
  app.use("/api", async (req, _res, next) => {
    try {
      await ensureBackendServices();
      await resolveAuthUser(req);
      next();
    } catch (err) {
      next(err);
    }
  });
  app.use("/api", verifyCsrfForCookieMutation);
  app.get("/api/auth/session", async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const [cls, infrastructure] = await Promise.all([
        repo.getClassRecord(),
        repo.getInfrastructureStatus()
      ]);
      const user = req.authUser ?? null;
      const isOwner = user?.role === "owner" && user.status === "approved";
      res.json({
        authenticated: Boolean(user),
        user,
        classInfo: {
          id: cls.id,
          name: cls.name || "Class 5E",
          description: cls.description,
          academic_year: cls.academic_year || "2026-27",
          timezone: cls.timezone || "Asia/Kolkata",
          ...isOwner ? { invite_code: cls.invite_code } : {}
        },
        infrastructure
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Session lookup failed" });
    }
  });
  const bootstrapOwnerSchema = z.object({
    displayName: z.string().trim().min(2, "Enter owner name (2+ characters)").max(80),
    email: z.string().trim().email("Enter a valid owner email"),
    password: z.string().min(8, "Password must be at least 8 characters").max(128),
    inviteCode: z.string().trim().min(4, "Invite code must be at least 4 characters").max(40)
  });
  app.post("/api/auth/bootstrap-owner", async (req, res) => {
    try {
      const parsed = bootstrapOwnerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid input" });
        return;
      }
      const { repo } = getBackendServices();
      if (await repo.hasOwnerAccount()) {
        res.status(409).json({ error: "The sole owner account has already been set up." });
        return;
      }
      const owner = await repo.bootstrapOwner(parsed.data);
      const token = createSessionToken(owner.id, owner.role, owner.class_id);
      setSessionCookie(req, res, token);
      res.status(201).json({ user: owner, token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Owner setup failed" });
    }
  });
  const registerStudentSchema = z.object({
    inviteCode: z.string().trim().min(3, "Enter the private class invite code").max(40),
    displayName: z.string().trim().min(2, "Enter your full name").max(80),
    rollNumber: z.string().trim().min(1, "Enter your Class 5 roll number").max(24).regex(/^[A-Za-z0-9\- ]+$/, "Roll number may only contain letters, numbers, and hyphens"),
    password: z.string().min(6, "Choose a password of at least 6 characters").max(128)
  });
  app.post("/api/auth/register", async (req, res) => {
    try {
      const parsed = registerStudentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid registration data" });
        return;
      }
      const { repo } = getBackendServices();
      if (!await repo.hasOwnerAccount()) {
        res.status(400).json({
          error: "The Class 5 archive owner must complete initial setup before students can join."
        });
        return;
      }
      const student = await repo.registerStudent(parsed.data);
      const token = createSessionToken(student.id, student.role, student.class_id);
      setSessionCookie(req, res, token);
      res.status(201).json({ user: student, token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Registration failed" });
    }
  });
  const loginSchema = z.object({
    identifier: z.string().trim().min(1, "Enter your roll number or owner email").max(120),
    password: z.string().min(1, "Enter your password").max(128)
  });
  app.post("/api/auth/login", async (req, res) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid credentials" });
        return;
      }
      const { repo } = getBackendServices();
      const user = await repo.authenticateUser(parsed.data.identifier, parsed.data.password);
      if (!user) {
        res.status(401).json({ error: "Invalid roll number / email or password." });
        return;
      }
      const token = createSessionToken(user.id, user.role, user.class_id);
      setSessionCookie(req, res, token);
      res.json({ user, token });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Login failed" });
    }
  });
  app.post("/api/auth/logout", (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });
  app.post("/api/auth/change-password", async (req, res) => {
    try {
      if (!req.authUser) {
        res.status(401).json({ error: "Authentication required." });
        return;
      }
      const schema = z.object({
        currentPassword: z.string().min(1, "Enter your current password").max(128),
        newPassword: z.string().min(6, "New password must be at least 6 characters").max(128)
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid password input" });
        return;
      }
      if (req.authUser.role === "owner" && parsed.data.newPassword.length < 8) {
        res.status(400).json({ error: "Owner password must be at least 8 characters long." });
        return;
      }
      const { repo } = getBackendServices();
      await repo.changePassword(req.authUser.id, parsed.data.currentPassword, parsed.data.newPassword);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to change password" });
    }
  });
  app.post("/api/auth/firebase-login", async (req, res) => {
    try {
      const schema = z.object({ idToken: z.string().min(20, "Missing Firebase ID token") });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid Firebase token payload" });
        return;
      }
      const verified = await verifyFirebaseIdToken(parsed.data.idToken);
      const { repo } = getBackendServices();
      const user = await repo.findOrLinkFirebaseUser({
        firebaseUid: verified.uid,
        email: verified.email,
        name: verified.name
      });
      if (!user) {
        res.json({
          needsClassJoin: true,
          firebaseUser: {
            email: verified.email,
            name: verified.name
          }
        });
        return;
      }
      const token = createSessionToken(user.id, user.role, user.class_id);
      setSessionCookie(req, res, token);
      res.json({ needsClassJoin: false, user, token });
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : "Firebase authentication failed" });
    }
  });
  app.post("/api/auth/firebase-join", async (req, res) => {
    try {
      const schema = z.object({
        idToken: z.string().min(20, "Missing Firebase ID token"),
        inviteCode: z.string().trim().min(3, "Enter the private Class 5E invite code").max(40),
        displayName: z.string().trim().min(2, "Enter your full name").max(80),
        rollNumber: z.string().trim().min(1, "Enter your Class 5E roll number").max(24).regex(/^[A-Za-z0-9\- ]+$/, "Roll number may only contain letters, numbers, and hyphens")
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid registration data" });
        return;
      }
      const verified = await verifyFirebaseIdToken(parsed.data.idToken);
      const { repo } = getBackendServices();
      if (!await repo.hasOwnerAccount()) {
        res.status(400).json({
          error: "The Class 5E archive owner must complete initial setup before students can join."
        });
        return;
      }
      const student = await repo.registerFirebaseStudent({
        firebaseUid: verified.uid,
        email: verified.email,
        inviteCode: parsed.data.inviteCode,
        displayName: parsed.data.displayName,
        rollNumber: parsed.data.rollNumber
      });
      const token = createSessionToken(student.id, student.role, student.class_id);
      setSessionCookie(req, res, token);
      res.status(201).json({ user: student, token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Firebase Class 5E join failed" });
    }
  });
  app.get("/api/storage/file", async (req, res) => {
    try {
      const bucket = String(req.query.bucket || "");
      const storagePath = String(req.query.path || "");
      const exp = String(req.query.exp || "");
      const sig = String(req.query.sig || "");
      if (bucket !== "notebook-pages" && bucket !== "pdf-archives") {
        res.status(400).json({ error: "Invalid bucket" });
        return;
      }
      if (!verifySignedStorageSignature(bucket, storagePath, exp, sig)) {
        res.status(403).json({ error: "Signed storage URL is invalid or expired." });
        return;
      }
      const { storage } = getBackendServices();
      const fileBuffer = await storage.readLocalObject(bucket, storagePath);
      if (!fileBuffer) {
        res.status(404).json({ error: "Private file not found" });
        return;
      }
      let contentType = "application/octet-stream";
      if (storagePath.endsWith(".pdf")) contentType = "application/pdf";
      else if (storagePath.endsWith(".png")) contentType = "image/png";
      else if (storagePath.endsWith(".webp")) contentType = "image/webp";
      else if (storagePath.endsWith(".jpg") || storagePath.endsWith(".jpeg")) contentType = "image/jpeg";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (req.query.download === "1") {
        const filename = storagePath.split("/").pop() || "classwork-file";
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      }
      res.send(fileBuffer);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to read private file" });
    }
  });
  app.get("/api/dashboard", requireApproved, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const requestedDate = typeof req.query.date === "string" ? req.query.date : getTodayIstDate();
      const selectedDate = isValidAcademicDate(requestedDate) ? requestedDate : getTodayIstDate();
      const summary = await repo.getDashboardSummary(selectedDate, req.authUser.role === "owner");
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load dashboard" });
    }
  });
  app.get("/api/subjects", requireApproved, async (_req, res) => {
    try {
      const { repo } = getBackendServices();
      const subjects = await repo.listSubjects();
      res.json({ subjects });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load subjects" });
    }
  });
  app.get("/api/tasks", requireApproved, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const tasks = await repo.listTasks(
        {
          subjectId: typeof req.query.subjectId === "string" ? req.query.subjectId : void 0,
          academicDate: typeof req.query.academicDate === "string" ? req.query.academicDate : void 0,
          dateFrom: typeof req.query.dateFrom === "string" ? req.query.dateFrom : void 0,
          dateTo: typeof req.query.dateTo === "string" ? req.query.dateTo : void 0,
          status: typeof req.query.status === "string" ? req.query.status : void 0,
          search: typeof req.query.search === "string" ? req.query.search : void 0,
          contributorId: typeof req.query.contributorId === "string" ? req.query.contributorId : void 0
        },
        req.authUser.role === "owner"
      );
      res.json({ tasks });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to list tasks" });
    }
  });
  app.get("/api/tasks/similar", requireApproved, async (req, res) => {
    try {
      const subjectId = typeof req.query.subjectId === "string" ? req.query.subjectId.trim() : "";
      const academicDate = typeof req.query.academicDate === "string" ? req.query.academicDate.trim() : "";
      const title = typeof req.query.title === "string" ? req.query.title.trim() : "";
      const chapter = typeof req.query.chapter === "string" ? req.query.chapter.trim() : void 0;
      const exercise = typeof req.query.exercise === "string" ? req.query.exercise.trim() : void 0;
      if (!subjectId || !isValidAcademicDate(academicDate) || title.length < 2) {
        res.json({ suggestions: [] });
        return;
      }
      const { repo } = getBackendServices();
      const tasks = await repo.listTasks({ subjectId }, req.authUser.role === "owner");
      const suggestions = findSimilarTasks({ subjectId, academicDate, title, chapter, exercise }, tasks);
      res.json({ suggestions });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to check similar tasks" });
    }
  });
  app.get("/api/tasks/:id", requireApproved, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const task = await repo.getTaskDetail(String(req.params.id), req.authUser.role === "owner");
      if (!task) {
        res.status(404).json({ error: "Task not found" });
        return;
      }
      res.json({ task });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load task" });
    }
  });
  const createTaskSchema = z.object({
    subjectId: z.string().min(1),
    academicDate: z.string().refine(isValidAcademicDate, "Enter a valid academic date (YYYY-MM-DD)"),
    title: z.string().trim().min(2, "Enter a clear task title").max(180),
    chapter: z.string().trim().max(120).optional().nullable(),
    exercise: z.string().trim().max(120).optional().nullable(),
    pageNumbers: z.string().trim().max(80).optional().nullable(),
    questionNumbers: z.string().trim().max(120).optional().nullable(),
    instructions: z.string().trim().max(600).optional().nullable(),
    expectedPageCount: z.number().int().min(1).max(50).optional()
  });
  app.post("/api/tasks", requireApproved, async (req, res) => {
    try {
      const parsed = createTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid task data" });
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
        createdBy: req.authUser.id
      });
      res.status(201).json({ task });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to create task" });
    }
  });
  const updateTaskSchema = z.object({
    academic_date: z.string().refine(isValidAcademicDate, "Invalid date").optional(),
    title: z.string().trim().min(2).max(180).optional(),
    subject_id: z.string().min(1).optional(),
    chapter: z.string().trim().max(120).nullable().optional(),
    exercise: z.string().trim().max(120).nullable().optional(),
    page_numbers: z.string().trim().max(80).nullable().optional(),
    question_numbers: z.string().trim().max(120).nullable().optional(),
    instructions: z.string().trim().max(600).nullable().optional(),
    date_change_reason: z.string().trim().max(300).optional()
  });
  app.patch("/api/tasks/:id", requireOwner, async (req, res) => {
    try {
      const parsed = updateTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid task update" });
        return;
      }
      const { repo } = getBackendServices();
      const task = await repo.updateTaskByOwner(req.authUser.id, String(req.params.id), parsed.data);
      res.json({ task });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update task" });
    }
  });
  app.post("/api/tasks/merge", requireOwner, async (req, res) => {
    try {
      const schema = z.object({
        sourceTaskId: z.string().min(1),
        targetTaskId: z.string().min(1),
        reason: z.string().trim().max(300).optional()
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Select both source and target tasks to merge." });
        return;
      }
      const { repo } = getBackendServices();
      const merged = await repo.mergeTasksByOwner(
        req.authUser.id,
        parsed.data.sourceTaskId,
        parsed.data.targetTaskId,
        parsed.data.reason
      );
      res.json({ task: merged });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to merge tasks" });
    }
  });
  app.post("/api/tasks/:id/finalise", requireOwner, async (req, res) => {
    try {
      const finalised = Boolean(req.body?.finalised);
      const { repo } = getBackendServices();
      const task = await repo.finaliseTaskByOwner(req.authUser.id, String(req.params.id), finalised);
      res.json({ task });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update finalisation status" });
    }
  });
  app.get("/api/submissions", requireApproved, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const isOwner = req.authUser.role === "owner";
      const mineOnly = req.query.mine === "1";
      const submissions = await repo.listSubmissions(
        {
          subjectId: typeof req.query.subjectId === "string" ? req.query.subjectId : void 0,
          academicDate: typeof req.query.academicDate === "string" ? req.query.academicDate : void 0,
          dateFrom: typeof req.query.dateFrom === "string" ? req.query.dateFrom : void 0,
          dateTo: typeof req.query.dateTo === "string" ? req.query.dateTo : void 0,
          search: typeof req.query.search === "string" ? req.query.search : void 0,
          contributorId: mineOnly ? req.authUser.id : typeof req.query.contributorId === "string" ? req.query.contributorId : void 0,
          includeHidden: isOwner && req.query.includeHidden !== "0"
        },
        isOwner
      );
      res.json({ submissions });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to list submissions" });
    }
  });
  app.post(
    "/api/submissions",
    requireApproved,
    imageUpload.array("files", 20),
    async (req, res) => {
      try {
        const files = req.files || [];
        if (files.length === 0) {
          res.status(400).json({ error: "Attach at least one notebook page photo before submitting." });
          return;
        }
        const confirmationChecked = req.body.confirmationChecked === "true";
        if (!confirmationChecked) {
          res.status(400).json({
            error: "You must tick the mandatory accuracy confirmation checkbox before submitting."
          });
          return;
        }
        const academicDate = String(req.body.academicDate || "");
        if (!isValidAcademicDate(academicDate)) {
          res.status(400).json({ error: "Provide a valid academic work date (YYYY-MM-DD)." });
          return;
        }
        let pageMeta = [];
        try {
          pageMeta = JSON.parse(String(req.body.pageMeta || "[]"));
        } catch {
          pageMeta = [];
        }
        for (const f of files) {
          if (!validateImageMagicBytes(f.buffer, f.mimetype)) {
            res.status(400).json({
              error: `File "${f.originalname}" failed image integrity validation. Upload genuine JPEG, PNG, or WebP photos.`
            });
            return;
          }
        }
        const { repo, storage } = getBackendServices();
        const cls = await repo.getClassRecord();
        let taskId = typeof req.body.taskId === "string" ? req.body.taskId.trim() : "";
        if (!taskId) {
          const subjectId = String(req.body.subjectId || "").trim();
          const title = String(req.body.title || "").trim();
          if (!subjectId || title.length < 2) {
            res.status(400).json({
              error: "Select an existing task or provide a subject and clear task title."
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
            createdBy: req.authUser.id
          });
          taskId = createdTask.id;
        }
        const uploadedPages = [];
        const batchId = crypto6.randomUUID();
        for (let idx = 0; idx < files.length; idx++) {
          const f = files[idx];
          const ext = extFromMime(f.mimetype);
          const storagePath = `class5/${academicDate}/${taskId}/${batchId}_p${idx + 1}.${ext}`;
          await storage.uploadObject("notebook-pages", storagePath, f.buffer, f.mimetype);
          const meta = pageMeta[idx] || {};
          uploadedPages.push({
            pageNumber: idx + 1,
            storageBucket: "notebook-pages",
            storagePath,
            originalFilename: f.originalname.slice(0, 140),
            mimeType: f.mimetype,
            fileSizeBytes: f.size,
            width: Number(meta.width) || 1200,
            height: Number(meta.height) || 1600,
            rotation: normalizeRotation(Number(meta.rotation) || 0)
          });
        }
        const submission = await repo.createSubmission({
          taskId,
          contributorId: req.authUser.id,
          academicDate,
          notes: req.body.notes ? String(req.body.notes).slice(0, 500) : null,
          confirmationChecked: true,
          pages: uploadedPages
        });
        res.status(201).json({ submission, taskId });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Submission upload failed" });
      }
    }
  );
  app.patch(
    "/api/submissions/:id/moderate",
    requireOwner,
    async (req, res) => {
      try {
        const schema = z.object({
          is_hidden: z.boolean(),
          hidden_reason: z.string().trim().max(300).nullable().optional()
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: "Invalid moderation payload" });
          return;
        }
        const { repo } = getBackendServices();
        const submission = await repo.moderateSubmissionByOwner(
          req.authUser.id,
          String(req.params.id),
          parsed.data
        );
        res.json({ submission });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Moderation failed" });
      }
    }
  );
  app.delete("/api/submissions/:id", requireOwner, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      await repo.deleteSubmissionByOwner(
        req.authUser.id,
        String(req.params.id),
        typeof req.body?.reason === "string" ? req.body.reason : void 0
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to delete submission" });
    }
  });
  app.post(
    "/api/notebook/tasks/:taskId/slots/:slotNumber/select",
    requireApproved,
    async (req, res) => {
      try {
        const slotNumber = Number(req.params.slotNumber);
        if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 100) {
          res.status(400).json({ error: "Invalid page slot number." });
          return;
        }
        const schema = z.object({
          submissionPageId: z.string().nullable().optional(),
          rotationOverride: z.number().int().optional(),
          slotStatus: z.enum([
            "awaiting_review",
            "available_alternatives",
            "selected",
            "needs_replacement",
            "missing",
            "finalised"
          ]).optional(),
          includeInCompilation: z.boolean().optional(),
          note: z.string().trim().max(300).nullable().optional(),
          reason: z.string().trim().max(300).nullable().optional(),
          actionType: z.enum([
            "select",
            "replace",
            "restore",
            "rotate",
            "remove_from_compilation",
            "mark_missing",
            "mark_needs_replacement",
            "student_suggestion"
          ]).optional()
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: "Invalid notebook slot update payload." });
          return;
        }
        const { repo } = getBackendServices();
        const selection = await repo.selectNotebookPage(
          req.authUser.id,
          req.authUser.role,
          String(req.params.taskId),
          slotNumber,
          {
            submissionPageId: parsed.data.submissionPageId ?? null,
            rotationOverride: parsed.data.rotationOverride,
            slotStatus: parsed.data.slotStatus,
            includeInCompilation: parsed.data.includeInCompilation,
            note: parsed.data.note,
            reason: parsed.data.reason,
            actionType: parsed.data.actionType
          }
        );
        res.json({ selection });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update page slot" });
      }
    }
  );
  app.post(
    "/api/notebook/tasks/:taskId/slots",
    requireOwner,
    async (req, res) => {
      try {
        const { repo } = getBackendServices();
        const selection = await repo.addNotebookSlot(
          req.authUser.id,
          String(req.params.taskId),
          typeof req.body?.note === "string" ? req.body.note : null
        );
        res.status(201).json({ selection });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to add page slot" });
      }
    }
  );
  app.put(
    "/api/notebook/tasks/:taskId/slots/reorder",
    requireOwner,
    async (req, res) => {
      try {
        const schema = z.object({ orderedSelectionIds: z.array(z.string().min(1)).min(1) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: "Provide ordered selection IDs." });
          return;
        }
        const { repo } = getBackendServices();
        const selections = await repo.reorderNotebookSlots(
          req.authUser.id,
          String(req.params.taskId),
          parsed.data.orderedSelectionIds
        );
        res.json({ selections });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to reorder slots" });
      }
    }
  );
  app.post(
    "/api/notebook/history/:historyId/restore",
    requireOwner,
    async (req, res) => {
      try {
        const { repo } = getBackendServices();
        const selection = await repo.restorePageVersion(
          req.authUser.id,
          String(req.params.historyId),
          typeof req.body?.reason === "string" ? req.body.reason : null
        );
        res.json({ selection });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to restore previous page" });
      }
    }
  );
  app.get("/api/reports", requireApproved, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const reports = await repo.listReports(req.authUser.id, req.authUser.role === "owner");
      res.json({ reports });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load reports" });
    }
  });
  app.post("/api/reports", requireApproved, async (req, res) => {
    try {
      const schema = z.object({
        taskId: z.string().min(1),
        submissionId: z.string().min(1),
        submissionPageId: z.string().nullable().optional(),
        reasonCategory: z.enum([
          "unclear_photo",
          "incomplete_work",
          "wrong_subject_or_date",
          "potential_error",
          "inappropriate",
          "other"
        ]),
        details: z.string().trim().min(3, "Please describe the issue briefly").max(600)
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid report payload" });
        return;
      }
      const { repo } = getBackendServices();
      const report = await repo.createReport({
        ...parsed.data,
        reportedBy: req.authUser.id
      });
      res.status(201).json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to submit report" });
    }
  });
  app.patch("/api/reports/:id", requireOwner, async (req, res) => {
    try {
      const schema = z.object({
        status: z.enum(["open", "reviewed", "resolved", "dismissed"]),
        owner_note: z.string().trim().max(400).nullable().optional()
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid report update" });
        return;
      }
      const { repo } = getBackendServices();
      const report = await repo.reviewReportByOwner(req.authUser.id, String(req.params.id), parsed.data);
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update report" });
    }
  });
  app.get("/api/pdfs", requireApproved, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const archives = await repo.listPdfArchives(req.authUser.role === "owner");
      res.json({ archives });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to list PDF archives" });
    }
  });
  app.get("/api/pdfs/compile", requireOwner, async (req, res) => {
    try {
      const pdfType = String(req.query.pdfType || "daily_combined");
      if (pdfType !== "daily_combined" && pdfType !== "subject_notebook" && pdfType !== "complete_class_notebook") {
        res.status(400).json({ error: "Invalid PDF type" });
        return;
      }
      const { repo } = getBackendServices();
      const payload = await repo.buildPdfCompilationPayload({
        pdfType,
        academicDate: typeof req.query.academicDate === "string" ? req.query.academicDate : null,
        subjectId: typeof req.query.subjectId === "string" ? req.query.subjectId : null
      });
      res.json(payload);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Compilation failed" });
    }
  });
  app.post(
    "/api/pdfs/publish",
    requireOwner,
    pdfUpload.single("pdf"),
    async (req, res) => {
      try {
        const file = req.file;
        if (!file || !validatePdfMagicBytes(file.buffer)) {
          res.status(400).json({ error: "Upload a valid generated PDF file." });
          return;
        }
        const pdfType = String(req.body.pdfType || "");
        if (pdfType !== "daily_combined" && pdfType !== "subject_notebook" && pdfType !== "complete_class_notebook") {
          res.status(400).json({ error: "Invalid PDF archive type." });
          return;
        }
        let warnings = [];
        try {
          warnings = JSON.parse(String(req.body.generationWarnings || "[]"));
        } catch {
          warnings = [];
        }
        const { repo } = getBackendServices();
        const archive = await repo.savePublishedPdfArchive({
          actorId: req.authUser.id,
          pdfType,
          subjectId: req.body.subjectId ? String(req.body.subjectId) : null,
          academicDate: req.body.academicDate ? String(req.body.academicDate) : null,
          title: String(req.body.title || "Class 5 Digital Notebook").slice(0, 180),
          pdfBuffer: file.buffer,
          pageCount: Math.max(1, Number(req.body.pageCount) || 1),
          taskCount: Math.max(0, Number(req.body.taskCount) || 0),
          missingPagesCount: Math.max(0, Number(req.body.missingPagesCount) || 0),
          generationWarnings: warnings
        });
        res.status(201).json({ archive });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "PDF publication failed" });
      }
    }
  );
  app.patch("/api/pdfs/:id/status", requireOwner, async (req, res) => {
    try {
      const schema = z.object({ status: z.enum(["draft", "published", "archived"]) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid status" });
        return;
      }
      const { repo } = getBackendServices();
      const archive = await repo.updatePdfArchiveStatus(
        req.authUser.id,
        String(req.params.id),
        parsed.data.status
      );
      res.json({ archive });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update PDF status" });
    }
  });
  app.get("/api/admin/students", requireOwner, async (_req, res) => {
    try {
      const { repo } = getBackendServices();
      const students = await repo.listStudents();
      res.json({ students });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to list students" });
    }
  });
  app.patch("/api/admin/students/:id", requireOwner, async (req, res) => {
    try {
      const schema = z.object({
        display_name: z.string().trim().min(2).max(80).optional(),
        roll_number: z.string().trim().min(1).max(24).optional(),
        status: z.enum(["pending", "approved", "suspended"]).optional()
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid student update" });
        return;
      }
      const { repo } = getBackendServices();
      const student = await repo.updateStudentByOwner(req.authUser.id, String(req.params.id), parsed.data);
      res.json({ student });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update student" });
    }
  });
  app.patch("/api/admin/subjects/:id", requireOwner, async (req, res) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(80).optional(),
        short_name: z.string().trim().min(2).max(30).optional(),
        is_active: z.boolean().optional()
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid subject update" });
        return;
      }
      const { repo } = getBackendServices();
      const subject = await repo.updateSubjectByOwner(req.authUser.id, String(req.params.id), parsed.data);
      res.json({ subject });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update subject" });
    }
  });
  app.patch("/api/admin/class", requireOwner, async (req, res) => {
    try {
      const schema = z.object({
        description: z.string().trim().max(300).nullable().optional(),
        academic_year: z.string().trim().min(4).max(20).optional(),
        invite_code: z.string().trim().min(4).max(40).optional()
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid class settings" });
        return;
      }
      const { repo } = getBackendServices();
      const classInfo = await repo.updateClassSettings(req.authUser.id, parsed.data);
      res.json({ classInfo });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to update class settings" });
    }
  });
  app.get("/api/admin/audit-logs", requireOwner, async (req, res) => {
    try {
      const { repo } = getBackendServices();
      const limit = Number(req.query.limit) || 120;
      const logs = await repo.listAuditLogs(limit);
      res.json({ logs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load audit logs" });
    }
  });
  app.use((err, _req, res, _next) => {
    const message = err instanceof Error ? err.message : "Unexpected server error";
    res.status(400).json({ error: message });
  });
  return app;
}

// server.ts
async function startServer() {
  const app = createApiApp();
  const isProd = process.env.NODE_ENV === "production";
  const port = !isProd ? 3e3 : Number(process.env.PORT) || 3e3;
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === "true" ? false : void 0
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path4.resolve(process.cwd(), "dist");
    app.use(express2.static(distDir));
    app.get("*", (_req, res) => {
      const indexPath = path4.join(distDir, "index.html");
      if (fs3.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send("Build output not found. Run npm run build first.");
      }
    });
  }
  app.listen(port, "0.0.0.0", () => {
    console.log(`Classwork server listening on http://0.0.0.0:${port}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start Classwork server:", err);
  process.exit(1);
});
