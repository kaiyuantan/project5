/**
 * Task 2.3: screenshot uploads for cases.
 *
 * Standalone building blocks; the case routes (task 2.2) call them. Nothing is mounted here.
 *
 *   readMultipartFile(req)        read one image from a multipart/form-data body, size-capped
 *   saveScreenshot(caseId, file)  verify the real type, store under a random name, insert the row
 *   attachmentDownloadHandler()   serve a stored file only if the requester may read its case
 *
 * Wiring for 2.2: put `requireAnyPermission('case:read:own', 'case:read:all')` first on the
 * download route (`/cases/:caseId/attachments/:attachmentId`), then this handler. The handler
 * re-checks access itself and denies by default.
 *
 * Storage: the directory comes from the `uploadDir` option, else the existing `UPLOAD_DIR`
 * setting (default ./storage/uploads, outside src/public, so never served as static files).
 * The database is the source of truth for names, types and sizes; the client's file name and
 * content-type are never used for a path or a header.
 *
 * No multipart library is used (adding one is a separate dependency PR). The parser below
 * buffers at most MAX_UPLOAD_BYTES plus a small overhead and rejects anything larger.
 */
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Request, RequestHandler } from 'express';
import { getConfig } from '../../config/index.js';
import { getPool } from '../../db/client.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../permissions/index.js';

/** Same limit as the attachments table CHECK (5 MiB). */
export const MAX_UPLOAD_BYTES = 5_242_880;

/** Allowlist: the only types stored. Matches the attachments.content_type CHECK. */
export const ALLOWED_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const;
export type AllowedType = keyof typeof ALLOWED_TYPES;

/** The shape of a stored name: 32 hex characters (128 random bits) and an allowlisted extension. */
const STORED_NAME = /^[0-9a-f]{32}\.(png|jpg|webp)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A rejected upload. Messages are safe to show the user. */
export class UploadError extends HttpError {}

/** The part of pg's Pool/Client that this module needs (lets tests pass a fake). */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface UploadedFile {
  bytes: Buffer;
  /** Name sent by the browser. Untrusted: stored only as a label, never used in a path. */
  originalName: string;
  /** Content-Type the browser claimed. Untrusted: ignored for the decision. */
  claimedType?: string | undefined;
}

export interface StoredAttachment {
  id: string;
  caseId: string;
  storedName: string;
  originalName: string;
  contentType: AllowedType;
  sizeBytes: number;
}

export interface StorageOptions {
  uploadDir?: string;
  db?: Queryable;
}

/** Absolute upload directory: the option, else UPLOAD_DIR from config. */
export function resolveUploadDir(uploadDir?: string): string {
  return path.resolve(uploadDir ?? getConfig().UPLOAD_DIR);
}

/** Looks at the first bytes (magic numbers), not at what the client says. Null means not allowed. */
export function detectImageType(bytes: Buffer): AllowedType | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/** A label for display only: no directories, no control characters, bounded length. */
export function cleanOriginalName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = Array.from(base)
    .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f && !'"<>:*?|'.includes(ch))
    .join('')
    .trim();
  return cleaned.slice(0, 120) || 'screenshot';
}

/** A fresh random stored name for a verified type, e.g. `3f9c...e1.png`. */
export function newStoredName(type: AllowedType): string {
  return `${randomBytes(16).toString('hex')}.${ALLOWED_TYPES[type]}`;
}

/**
 * Checks size and real type, writes the file under a random name, inserts the attachments row.
 * Throws UploadError (400 or 413) for anything not allowed. If the insert fails, the file is removed.
 */
export async function saveScreenshot(
  caseId: string,
  file: UploadedFile,
  options: StorageOptions = {},
): Promise<StoredAttachment> {
  if (!UUID.test(caseId)) throw new UploadError(400, 'Invalid case');
  if (file.bytes.length === 0) throw new UploadError(400, 'The file is empty');
  if (file.bytes.length > MAX_UPLOAD_BYTES) {
    throw new UploadError(413, 'The file is too large (5 MB maximum)');
  }
  const type = detectImageType(file.bytes);
  if (!type) throw new UploadError(400, 'Only PNG, JPEG or WebP images are allowed');

  const dir = resolveUploadDir(options.uploadDir);
  await mkdir(dir, { recursive: true });
  const storedName = newStoredName(type);
  const target = path.join(dir, storedName);
  // 'wx': never overwrite an existing file.
  await writeFile(target, file.bytes, { flag: 'wx', mode: 0o600 });

  const originalName = cleanOriginalName(file.originalName);
  try {
    const db = options.db ?? getPool();
    const result = await db.query(
      `INSERT INTO attachments (case_id, stored_name, original_name, content_type, size_bytes)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [caseId, storedName, originalName, type, file.bytes.length],
    );
    return {
      id: String(result.rows[0]?.id),
      caseId,
      storedName,
      originalName,
      contentType: type,
      sizeBytes: file.bytes.length,
    };
  } catch (err) {
    await unlink(target).catch(() => undefined);
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Multipart reading (single file, small fields)

export interface MultipartResult {
  fields: Record<string, string>;
  file?: UploadedFile & { fieldName: string };
}

const FIELD_OVERHEAD_BYTES = 64 * 1024;

async function readBody(req: Request, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    throw new UploadError(413, 'The upload is too large (5 MB maximum)');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > limit) throw new UploadError(413, 'The upload is too large (5 MB maximum)');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function boundaryOf(contentType: string | undefined): string {
  const match = /^multipart\/form-data;.*\bboundary=(?:"([^"]{1,200})"|([^;\s]{1,200}))/i.exec(
    contentType ?? '',
  );
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) throw new UploadError(400, 'Expected a multipart/form-data upload');
  return boundary;
}

/** Splits a multipart body into text fields and at most one file part. Pure: no I/O. */
export function parseMultipart(body: Buffer, boundary: string): MultipartResult {
  const delimiter = Buffer.from(`--${boundary}`);
  const separator = Buffer.concat([Buffer.from('\r\n'), delimiter]);
  const result: MultipartResult = { fields: {} };
  let pos = body.indexOf(delimiter);
  if (pos < 0) throw new UploadError(400, 'Malformed upload');

  for (;;) {
    pos += delimiter.length;
    const marker = body.subarray(pos, pos + 2).toString('latin1');
    if (marker === '--') break; // closing delimiter
    if (marker !== '\r\n') throw new UploadError(400, 'Malformed upload');
    pos += 2;
    const headerEnd = body.indexOf('\r\n\r\n', pos);
    if (headerEnd < 0) throw new UploadError(400, 'Malformed upload');
    const headers = body.subarray(pos, headerEnd).toString('utf8');
    const next = body.indexOf(separator, headerEnd + 4);
    if (next < 0) throw new UploadError(400, 'Malformed upload');
    const content = body.subarray(headerEnd + 4, next);
    pos = next + 2;

    const disposition = /^content-disposition:\s*(.*)$/im.exec(headers)?.[1] ?? '';
    const name = /[;\s]name="([^"]*)"/i.exec(disposition)?.[1];
    if (name === undefined) continue;
    const filename = /[;\s]filename="([^"]*)"/i.exec(disposition)?.[1];
    if (filename === undefined) {
      result.fields[name] = content.toString('utf8');
    } else if (filename === '' && content.length === 0) {
      continue; // an empty file input
    } else {
      if (result.file) throw new UploadError(400, 'Only one file may be uploaded');
      result.file = {
        fieldName: name,
        bytes: Buffer.from(content),
        originalName: filename,
        claimedType: /^content-type:\s*(.*)$/im.exec(headers)?.[1]?.trim(),
      };
    }
  }
  return result;
}

/**
 * Reads a multipart/form-data request into fields and one file, refusing bodies over
 * maxBytes (plus a little overhead for the text fields). Use it after the route's CSRF and
 * permission checks. Note: a CSRF token sent in a multipart field ends up in `fields`.
 */
export async function readMultipartFile(
  req: Request,
  options: { maxBytes?: number } = {},
): Promise<MultipartResult> {
  const limit = (options.maxBytes ?? MAX_UPLOAD_BYTES) + FIELD_OVERHEAD_BYTES;
  const boundary = boundaryOf(req.headers['content-type']);
  return parseMultipart(await readBody(req, limit), boundary);
}

// ---------------------------------------------------------------------------------------------
// Authorised download

/** The rule: attachments follow the parent case. Level 1 only their own, Level 2 all. */
export function mayReadCase(principal: Request['principal'], caseCreatedBy: string): boolean {
  if (!principal) return false;
  if (can(principal, 'case:read:all')) return true;
  return can(principal, 'case:read:own') && caseCreatedBy === principal.id;
}

/**
 * Handler for `GET .../cases/:caseId/attachments/:attachmentId`. Serves the file only if the
 * requester may read the parent case. Someone who may not gets the same 404 as a missing
 * attachment, so ids can't be probed. Headers come from the verified database record.
 */
export function attachmentDownloadHandler(options: StorageOptions = {}): RequestHandler {
  return async (req, res, next) => {
    try {
      const principal = req.principal;
      if (!principal) throw new HttpError(401, 'Sign in to continue');
      const { caseId, attachmentId } = req.params as Record<string, string | undefined>;
      if (!caseId || !attachmentId || !UUID.test(caseId) || !UUID.test(attachmentId)) {
        throw new HttpError(404, 'Not found');
      }

      const db = options.db ?? getPool();
      const { rows } = await db.query(
        `SELECT a.stored_name, a.content_type, a.size_bytes, c.created_by
           FROM attachments a JOIN cases c ON c.id = a.case_id
          WHERE a.id = $1 AND a.case_id = $2`,
        [attachmentId, caseId],
      );
      const row = rows[0];
      if (!row || !mayReadCase(principal, String(row.created_by))) {
        throw new HttpError(404, 'Not found');
      }

      const storedName = String(row.stored_name);
      const contentType = String(row.content_type);
      const ext = (ALLOWED_TYPES as Record<string, string | undefined>)[contentType];
      if (!STORED_NAME.test(storedName) || !ext) throw new HttpError(404, 'Not found');
      const dir = resolveUploadDir(options.uploadDir);
      const file = path.join(dir, storedName);
      if (path.dirname(file) !== dir) throw new HttpError(404, 'Not found'); // belt and braces

      const stream = createReadStream(file);
      stream.once('error', (err: NodeJS.ErrnoException) => {
        if (res.headersSent) {
          res.destroy(err);
        } else {
          next(err.code === 'ENOENT' ? new HttpError(404, 'Not found') : err);
        }
      });
      stream.once('open', () => {
        res.status(200);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Length', String(row.size_bytes));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `inline; filename="screenshot.${ext}"`);
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', 'private, no-store');
        stream.pipe(res);
      });
    } catch (err) {
      next(err);
    }
  };
}
