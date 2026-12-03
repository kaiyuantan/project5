import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  attachmentDownloadHandler,
  cleanOriginalName,
  detectImageType,
  MAX_UPLOAD_BYTES,
  parseMultipart,
  readMultipartFile,
  saveScreenshot,
  UploadError,
  type Queryable,
} from '../../src/modules/cases/attachments.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const ATT_ID = '22222222-2222-4222-8222-222222222222';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('rest of a png'),
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
]);

// Same grants as docs/SCHEMA.md for the case permissions.
const policy = buildPolicy([
  { key: 'case:read:own', description: 'own', grantedTo: ['level1'] },
  { key: 'case:read:all', description: 'all', grantedTo: ['level2', 'admin'] },
]);
const person = (id: string, role: string): Principal =>
  createPrincipal({ id, type: 'user', displayName: id, active: true, roles: [role] }, policy)!;
const owner = person('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'level1');
const otherL1 = person('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'level1');
const level2 = person('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'level2');

/** A fake database that records inserts and answers the download lookup. */
function fakeDb() {
  const inserts: unknown[][] = [];
  const attachments = new Map<string, Record<string, unknown>>();
  let n = 0;
  const db: Queryable = {
    async query(sql, params = []) {
      if (/^\s*INSERT INTO attachments/i.test(sql)) {
        inserts.push(params);
        n += 1;
        return { rows: [{ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` }] };
      }
      const row = attachments.get(`${String(params[0])}|${String(params[1])}`);
      return { rows: row ? [row] : [] };
    },
  };
  return { db, inserts, attachments };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'triago-uploads-'));
});
afterAll(() => {
  // temp dirs are small and in the OS temp folder; nothing to clean beyond each test's own
});

describe('2.3 detectImageType (magic bytes)', () => {
  it('accepts real PNG, JPEG and WebP', () => {
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(WEBP)).toBe('image/webp');
  });
  it('rejects other types even when they look harmless', () => {
    expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull();
    expect(
      detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    ).toBeNull();
    expect(detectImageType(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(detectImageType(Buffer.from('%PDF-1.7 ...'))).toBeNull();
    expect(detectImageType(Buffer.from('MZ\x90\x00executable'))).toBeNull();
    expect(detectImageType(Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe('2.3 saveScreenshot', () => {
  it('stores a valid image under a random name and inserts one parameterised row', async () => {
    const { db, inserts } = fakeDb();
    const saved = await saveScreenshot(
      CASE_ID,
      { bytes: PNG, originalName: 'shot.png' },
      { db, uploadDir: dir },
    );
    expect(saved.storedName).toMatch(/^[0-9a-f]{32}\.png$/);
    expect(readFileSync(path.join(dir, saved.storedName)).equals(PNG)).toBe(true);
    expect(inserts).toEqual([[CASE_ID, saved.storedName, 'shot.png', 'image/png', PNG.length]]);
  });

  it('rejects a wrong type (script, text, svg, pdf) and writes nothing', async () => {
    const { db, inserts } = fakeDb();
    for (const text of [
      '<script>alert(1)</script>',
      'hello',
      '<svg onload=alert(1)>',
      '%PDF-1.4',
    ]) {
      await expect(
        saveScreenshot(
          CASE_ID,
          { bytes: Buffer.from(text), originalName: 'x.png' },
          { db, uploadDir: dir },
        ),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(inserts).toHaveLength(0);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('ignores a spoofed content-type and a spoofed extension: the bytes decide', async () => {
    const { db } = fakeDb();
    await expect(
      saveScreenshot(
        CASE_ID,
        {
          bytes: Buffer.from('<?php system($_GET[1]); ?>'),
          originalName: 'cat.png',
          claimedType: 'image/png',
        },
        { db, uploadDir: dir },
      ),
    ).rejects.toBeInstanceOf(UploadError);
    // The reverse: a real JPEG claiming to be text is stored as a JPEG, with the extension from the bytes.
    const saved = await saveScreenshot(
      CASE_ID,
      { bytes: JPEG, originalName: 'evil.html', claimedType: 'text/html' },
      { db, uploadDir: dir },
    );
    expect(saved.contentType).toBe('image/jpeg');
    expect(saved.storedName).toMatch(/\.jpg$/);
  });

  it('enforces the 5 MB cap and rejects empty files', async () => {
    const { db, inserts } = fakeDb();
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_BYTES)]);
    await expect(
      saveScreenshot(CASE_ID, { bytes: big, originalName: 'big.png' }, { db, uploadDir: dir }),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      saveScreenshot(
        CASE_ID,
        { bytes: Buffer.alloc(0), originalName: 'e.png' },
        { db, uploadDir: dir },
      ),
    ).rejects.toMatchObject({ status: 400 });
    // exactly at the cap is fine
    const atCap = Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_BYTES - PNG.length)]);
    await saveScreenshot(CASE_ID, { bytes: atCap, originalName: 'ok.png' }, { db, uploadDir: dir });
    expect(inserts).toHaveLength(1);
  });

  it('never lets original_name influence the path', async () => {
    const { db } = fakeDb();
    const names = [
      '../../etc/passwd',
      '..\\..\\windows\\win.ini',
      '/abs/path.png',
      'a/../../b.png',
      '%2e%2e%2fx.png',
      'x\0.png',
    ];
    for (const originalName of names) {
      const saved = await saveScreenshot(
        CASE_ID,
        { bytes: PNG, originalName },
        { db, uploadDir: dir },
      );
      expect(saved.storedName).toMatch(/^[0-9a-f]{32}\.png$/);
      expect(saved.originalName).not.toMatch(/[\\/\0]/);
    }
    // only files directly inside the upload dir, nothing outside it
    expect(readdirSync(dir)).toHaveLength(names.length);
    expect(cleanOriginalName('../../x/evil.png')).toBe('evil.png');
    expect(cleanOriginalName('')).toBe('screenshot');
    expect(cleanOriginalName('a'.repeat(500)).length).toBe(120);
  });

  it('rejects a non-uuid case id before touching the disk', async () => {
    const { db } = fakeDb();
    await expect(
      saveScreenshot(
        "1'; DROP TABLE cases;--",
        { bytes: PNG, originalName: 'a.png' },
        { db, uploadDir: dir },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('removes the file if the insert fails', async () => {
    const db: Queryable = {
      query: () => Promise.reject(new Error('db down')),
    };
    await expect(
      saveScreenshot(CASE_ID, { bytes: PNG, originalName: 'a.png' }, { db, uploadDir: dir }),
    ).rejects.toThrow('db down');
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('gives every upload a different random name', async () => {
    const { db } = fakeDb();
    const names = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      names.add(
        (
          await saveScreenshot(
            CASE_ID,
            { bytes: PNG, originalName: 'same.png' },
            { db, uploadDir: dir },
          )
        ).storedName,
      );
    }
    expect(names.size).toBe(200);
    expect(readdirSync(dir)).toHaveLength(200);
  });
});

describe('2.3 multipart parsing', () => {
  const part = (headers: string, body: Buffer | string) =>
    Buffer.concat([
      Buffer.from(`--B\r\n${headers}\r\n\r\n`),
      Buffer.from(body),
      Buffer.from('\r\n'),
    ]);

  it('extracts fields and one file, binary-safe', () => {
    const body = Buffer.concat([
      part('Content-Disposition: form-data; name="problem"', 'It broke'),
      part(
        'Content-Disposition: form-data; name="screenshot"; filename="a.png"\r\nContent-Type: image/png',
        PNG,
      ),
      Buffer.from('--B--\r\n'),
    ]);
    const parsed = parseMultipart(body, 'B');
    expect(parsed.fields).toEqual({ problem: 'It broke' });
    expect(parsed.file?.bytes.equals(PNG)).toBe(true);
    expect(parsed.file?.originalName).toBe('a.png');
    expect(parsed.file?.claimedType).toBe('image/png');
  });

  it('rejects two files and malformed bodies', () => {
    const f = (n: string) =>
      part(`Content-Disposition: form-data; name="${n}"; filename="a.png"`, PNG);
    expect(() =>
      parseMultipart(Buffer.concat([f('a'), f('b'), Buffer.from('--B--')]), 'B'),
    ).toThrow(UploadError);
    expect(() => parseMultipart(Buffer.from('garbage'), 'B')).toThrow(UploadError);
    expect(() => parseMultipart(Buffer.from('--B\r\nContent-Disposition: x'), 'B')).toThrow(
      UploadError,
    );
  });

  describe('over HTTP', () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
      const app = express();
      app.post('/up', async (req, res, next) => {
        try {
          const { file } = await readMultipartFile(req);
          res.json({ size: file?.bytes.length ?? 0 });
        } catch (e) {
          next(e);
        }
      });
      app.use(errorHandler);
      await new Promise<void>((r) => {
        server = app.listen(0, '127.0.0.1', () => r());
      });
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    const form = (bytes: Buffer) => {
      const fd = new FormData();
      fd.append('screenshot', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'a.png');
      return fd;
    };

    it('accepts a normal upload', async () => {
      const res = await fetch(`${base}/up`, { method: 'POST', body: form(PNG) });
      expect(await res.json()).toEqual({ size: PNG.length });
    });
    it('refuses an oversize body with 413', async () => {
      const big = Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_BYTES + 200_000)]);
      const res = await fetch(`${base}/up`, { method: 'POST', body: form(big) });
      expect(res.status).toBe(413);
    });
    it('refuses a non-multipart body with 400', async () => {
      const res = await fetch(`${base}/up`, {
        method: 'POST',
        body: 'x',
        headers: { 'content-type': 'text/plain' },
      });
      expect(res.status).toBe(400);
    });
  });
});

describe('2.3 authorised download', () => {
  let server: Server;
  let base: string;
  let current: Principal | null = null;
  const harness = fakeDb();
  let storedName: string;
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'triago-dl-'));

  beforeAll(async () => {
    mkdirSync(uploadDir, { recursive: true });
    storedName = 'abcdef0123456789abcdef0123456789.png';
    writeFileSync(path.join(uploadDir, storedName), PNG);
    // a file outside the upload dir that traversal would reach
    writeFileSync(path.join(uploadDir, '..', 'secret-2-3.txt'), 'secret');
    harness.attachments.set(`${ATT_ID}|${CASE_ID}`, {
      stored_name: storedName,
      content_type: 'image/png',
      size_bytes: PNG.length,
      created_by: owner.id,
    });
    harness.attachments.set(`${ATT_ID.replace('2222', '3333')}|${CASE_ID}`, {
      stored_name: '../secret-2-3.txt',
      content_type: 'image/png',
      size_bytes: 6,
      created_by: owner.id,
    });

    const app = express();
    app.use((req, _res, next) => {
      req.principal = current;
      next();
    });
    app.get(
      '/cases/:caseId/attachments/:attachmentId',
      attachmentDownloadHandler({ db: harness.db, uploadDir }),
    );
    app.use(errorHandler);
    await new Promise<void>((r) => {
      server = app.listen(0, '127.0.0.1', () => r());
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(uploadDir, { recursive: true, force: true });
    rmSync(path.join(uploadDir, '..', 'secret-2-3.txt'), { force: true });
  });

  const get = (id = ATT_ID, caseId = CASE_ID) => fetch(`${base}/cases/${caseId}/attachments/${id}`);

  it('serves the owner with safe headers taken from the verified type', async () => {
    current = owner;
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="screenshot.png"');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it('serves Level 2 (case:read:all) any case', async () => {
    current = level2;
    expect((await get()).status).toBe(200);
  });

  it('denies another Level 1 user, hiding that the file exists', async () => {
    current = otherL1;
    const denied = await get();
    current = level2;
    const missing = await get('99999999-9999-4999-8999-999999999999');
    expect(denied.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await denied.text()).toBe(await missing.text());
  });

  it('denies anonymous requests and principals with no grants', async () => {
    current = null;
    expect((await get()).status).toBe(401);
    current = { id: owner.id, type: 'user', displayName: 'forged' }; // not made by createPrincipal
    expect((await get()).status).toBe(404);
  });

  it('refuses a stored_name that tries to leave the upload directory', async () => {
    current = owner;
    expect((await get(ATT_ID.replace('2222', '3333'))).status).toBe(404);
  });

  it('refuses ids that are not uuids', async () => {
    current = owner;
    expect((await get('..%2f..%2fetc%2fpasswd')).status).toBe(404);
    expect((await get(ATT_ID, 'not-a-uuid')).status).toBe(404);
  });

  it('returns 404 when the file is missing on disk', async () => {
    current = owner;
    harness.attachments.set(`${ATT_ID.replace('2222', '4444')}|${CASE_ID}`, {
      stored_name: 'ffffffffffffffffffffffffffffffff.png',
      content_type: 'image/png',
      size_bytes: 1,
      created_by: owner.id,
    });
    expect((await get(ATT_ID.replace('2222', '4444'))).status).toBe(404);
  });
});
