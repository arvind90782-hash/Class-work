import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SqliteClassworkRepository } from './db/sqliteAdapter';
import { LocalPrivateStorageService } from './storage';

function makeTempDbPath(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sangrah-auth-test-'));
  return { dir, dbPath: path.join(dir, 'test.db') };
}

test('owner env sync configures Nishant singh, classwork.admin@gmail.com, KVS5E-NX26, and supports password change & secret rotation', async () => {
  const { dir, dbPath } = makeTempDbPath();
  const repositories: SqliteClassworkRepository[] = [];
  const prevEmail = process.env.OWNER_EMAIL;
  const prevName = process.env.OWNER_DISPLAY_NAME;
  const prevPass = process.env.OWNER_INITIAL_PASSWORD;
  const prevInvite = process.env.CLASS_INVITE_CODE;

  try {
    process.env.OWNER_EMAIL = 'classwork.admin@gmail.com';
    process.env.OWNER_DISPLAY_NAME = 'Nishant singh';
    process.env.OWNER_INITIAL_PASSWORD = 'TempOwnerPassword1!';
    process.env.CLASS_INVITE_CODE = 'KVS5E-NX26';

    const storage = new LocalPrivateStorageService(path.join(dir, 'storage'));
    const repo = new SqliteClassworkRepository(storage, [], dbPath);
    repositories.push(repo);

    assert.equal(await repo.hasOwnerAccount(), true);
    const cls = await repo.getClassRecord();
    assert.equal(cls.name, 'Class 5E');
    assert.equal(cls.invite_code, 'KVS5E-NX26');

    const owner = await repo.authenticateUser('classwork.admin@gmail.com', 'TempOwnerPassword1!');
    assert.ok(owner);
    assert.equal(owner.role, 'owner');
    assert.equal(owner.status, 'approved');
    assert.equal(owner.display_name, 'Nishant singh');

    // Wrong password rejected
    assert.equal(await repo.authenticateUser('classwork.admin@gmail.com', 'WrongPass123'), null);

    // Owner changes password in-app
    await repo.changePassword(owner.id, 'TempOwnerPassword1!', 'UpdatedOwnerPass2!');
    assert.equal(await repo.authenticateUser('classwork.admin@gmail.com', 'TempOwnerPassword1!'), null);
    assert.ok(await repo.authenticateUser('classwork.admin@gmail.com', 'UpdatedOwnerPass2!'));

    // Re-opening with same env secret keeps the owner's in-app updated password
    const repoReopened = new SqliteClassworkRepository(storage, [], dbPath);
    repositories.push(repoReopened);
    assert.ok(await repoReopened.authenticateUser('classwork.admin@gmail.com', 'UpdatedOwnerPass2!'));

    // Rotating OWNER_INITIAL_PASSWORD in env resets the owner password cleanly
    process.env.OWNER_INITIAL_PASSWORD = 'RotatedSecretPass3!';
    const repoRotated = new SqliteClassworkRepository(storage, [], dbPath);
    repositories.push(repoRotated);
    assert.ok(await repoRotated.authenticateUser('classwork.admin@gmail.com', 'RotatedSecretPass3!'));

    // Student joins using the universal invite code KVS5E-NX26 and starts as pending student (never owner)
    const student = await repoRotated.registerStudent({
      inviteCode: 'KVS5E-NX26',
      displayName: 'Aarav Verma',
      rollNumber: '14',
      contact: 'aarav@example.com',
      password: 'studentpass',
    });
    assert.equal(student.role, 'student');
    assert.equal(student.status, 'pending');
    assert.equal(student.contact, 'aarav@example.com');
  } finally {
    if (prevEmail === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = prevEmail;
    if (prevName === undefined) delete process.env.OWNER_DISPLAY_NAME;
    else process.env.OWNER_DISPLAY_NAME = prevName;
    if (prevPass === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
    else process.env.OWNER_INITIAL_PASSWORD = prevPass;
    if (prevInvite === undefined) delete process.env.CLASS_INVITE_CODE;
    else process.env.CLASS_INVITE_CODE = prevInvite;
    repositories.forEach((repo) => repo.close());
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bootstrapOwner handles first-time setup and blocks duplicate owner creation', async () => {
  const { dir, dbPath } = makeTempDbPath();
  let repo: SqliteClassworkRepository | undefined;
  const prevPass = process.env.OWNER_INITIAL_PASSWORD;
  try {
    delete process.env.OWNER_INITIAL_PASSWORD;
    const storage = new LocalPrivateStorageService(path.join(dir, 'storage'));
    const activeRepo = new SqliteClassworkRepository(storage, [], dbPath);
    repo = activeRepo;

    assert.equal(await activeRepo.hasOwnerAccount(), false);

    const owner = await activeRepo.bootstrapOwner({
      displayName: 'Nishant singh',
      email: 'classwork.admin@gmail.com',
      password: 'FirstRunPassword9!',
      inviteCode: 'KVS5E-NX26',
    });
    assert.equal(owner.role, 'owner');
    assert.equal(owner.status, 'approved');
    assert.equal(owner.email, 'classwork.admin@gmail.com');

    // Second bootstrap must fail
    await assert.rejects(() =>
      activeRepo.bootstrapOwner({
        displayName: 'Intruder',
        email: 'other@example.com',
        password: 'AnotherPassword1!',
        inviteCode: 'KVS5E-NX26',
      })
    );
  } finally {
    if (prevPass === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
    else process.env.OWNER_INITIAL_PASSWORD = prevPass;
    repo?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
