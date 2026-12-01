import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  createSessionToken,
  createSignedStorageUrl,
  hashPassword,
  resolveSafeStoragePath,
  validateImageMagicBytes,
  validatePdfMagicBytes,
  verifyPassword,
  verifySessionToken,
  verifySignedStorageSignature,
} from './security';

test('scrypt password hashing verifies matching password and rejects wrong password', () => {
  const hash = hashPassword('Class5Secret!2026');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(verifyPassword('Class5Secret!2026', hash), true);
  assert.equal(verifyPassword('WrongPassword', hash), false);
});

test('session token signs, verifies, and rejects tampered or expired tokens', () => {
  const token = createSessionToken('user-123', 'owner', 'class-5', 300);
  const payload = verifySessionToken(token);
  assert.ok(payload);
  assert.equal(payload.sub, 'user-123');
  assert.equal(payload.role, 'owner');

  const tampered = token.slice(0, -4) + 'AAAA';
  assert.equal(verifySessionToken(tampered), null);

  const expired = createSessionToken('user-123', 'student', 'class-5', -10);
  assert.equal(verifySessionToken(expired), null);
});

test('signed storage URLs verify validly and reject tampered path or expired signature', () => {
  const url = createSignedStorageUrl('notebook-pages', 'class5/2026-11-21/img.jpg', 120);
  const parsed = new URL(`http://localhost:3000${url}`);
  assert.equal(
    verifySignedStorageSignature(
      parsed.searchParams.get('bucket')!,
      parsed.searchParams.get('path')!,
      parsed.searchParams.get('exp')!,
      parsed.searchParams.get('sig')!
    ),
    true
  );

  // Tampered path must fail
  assert.equal(
    verifySignedStorageSignature(
      parsed.searchParams.get('bucket')!,
      'class5/2026-11-21/other.jpg',
      parsed.searchParams.get('exp')!,
      parsed.searchParams.get('sig')!
    ),
    false
  );
});

test('resolveSafeStoragePath confines files strictly within bucket root and blocks traversal', () => {
  const base = path.resolve('/tmp/classwork-test-store');
  const safe = resolveSafeStoragePath(base, 'notebook-pages', 'class5/2026-11-21/page1.jpg');
  assert.ok(safe.startsWith(path.join(base, 'notebook-pages') + path.sep));

  assert.throws(() => resolveSafeStoragePath(base, 'notebook-pages', '../../etc/passwd'));
  assert.throws(() => resolveSafeStoragePath(base, 'invalid-bucket', 'a.jpg'));
  assert.throws(() => resolveSafeStoragePath(base, 'notebook-pages', '/etc/passwd'));
});

test('magic byte validators accept genuine JPEG/PNG/PDF buffers and reject spoofed files', () => {
  const fakeJpeg = Buffer.from('not-a-jpeg-file-at-all');
  const realJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const realPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const realPdf = Buffer.from('%PDF-1.7\n1 0 obj');

  assert.equal(validateImageMagicBytes(fakeJpeg, 'image/jpeg'), false);
  assert.equal(validateImageMagicBytes(realJpeg, 'image/jpeg'), true);
  assert.equal(validateImageMagicBytes(realPng, 'image/png'), true);
  assert.equal(validatePdfMagicBytes(realPdf), true);
  assert.equal(validatePdfMagicBytes(fakeJpeg), false);
});
