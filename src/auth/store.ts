import type pg from 'pg';
import type { Principal } from './principal.js';

/** What login needs to know about an email address. */
export interface LoginRecord {
  principalId: string;
  passwordHash: string;
  active: boolean;
}

export interface NewSession {
  idHash: string;
  principalId: string;
  createdAt: Date;
  expiresAt: Date;
  userAgent: string | undefined;
}

/** A stored session with its principal. Expiry and `active` are judged by the caller. */
export interface SessionRecord {
  principal: Principal;
  active: boolean;
  lastSeenAt: Date;
  expiresAt: Date;
}

/**
 * Persistence for login and sessions. Only hashes of session ids ever reach it.
 * Expiry rules live in `createAuth`, not here, so every store behaves the same.
 */
export interface AuthStore {
  findLogin(email: string): Promise<LoginRecord | undefined>;
  /** Inserts the session and records `users.last_login_at`. */
  createSession(session: NewSession): Promise<void>;
  findSession(idHash: string): Promise<SessionRecord | undefined>;
  touchSession(idHash: string, at: Date): Promise<void>;
  deleteSession(idHash: string): Promise<void>;
  updatePasswordHash(principalId: string, passwordHash: string): Promise<void>;
}

/** The Postgres store. Parameterised queries only. */
export function createPgAuthStore(pool: () => pg.Pool): AuthStore {
  return {
    async findLogin(email) {
      const { rows } = await pool().query<LoginRecord>(
        `SELECT u.principal_id AS "principalId", u.password_hash AS "passwordHash", p.active
           FROM users u JOIN principals p ON p.id = u.principal_id
          WHERE u.email = $1`,
        [email],
      );
      return rows[0];
    },

    async createSession(s) {
      const client = await pool().connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO sessions (id_hash, principal_id, created_at, last_seen_at, expires_at, user_agent)
           VALUES ($1, $2, $3, $3, $4, $5)`,
          [s.idHash, s.principalId, s.createdAt, s.expiresAt, s.userAgent ?? null],
        );
        await client.query('UPDATE users SET last_login_at = $2 WHERE principal_id = $1', [
          s.principalId,
          s.createdAt,
        ]);
        // Housekeeping: this principal's dead sessions.
        await client.query('DELETE FROM sessions WHERE principal_id = $1 AND expires_at <= $2', [
          s.principalId,
          s.createdAt,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async findSession(idHash) {
      const { rows } = await pool().query<{
        id: string;
        type: 'user' | 'service';
        display_name: string;
        active: boolean;
        roles: string[];
        last_seen_at: Date;
        expires_at: Date;
      }>(
        `SELECT p.id, p.type, p.display_name, p.active, s.last_seen_at, s.expires_at,
                COALESCE(array_agg(pr.role_key ORDER BY pr.role_key)
                         FILTER (WHERE pr.role_key IS NOT NULL), '{}') AS roles
           FROM sessions s
           JOIN principals p ON p.id = s.principal_id
           LEFT JOIN principal_roles pr ON pr.principal_id = p.id
          WHERE s.id_hash = $1
          GROUP BY p.id, s.id_hash`,
        [idHash],
      );
      const r = rows[0];
      if (!r) return undefined;
      return {
        principal: { id: r.id, type: r.type, displayName: r.display_name, roles: r.roles },
        active: r.active,
        lastSeenAt: r.last_seen_at,
        expiresAt: r.expires_at,
      };
    },

    async touchSession(idHash, at) {
      await pool().query('UPDATE sessions SET last_seen_at = $2 WHERE id_hash = $1', [idHash, at]);
    },

    async deleteSession(idHash) {
      await pool().query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
    },

    async updatePasswordHash(principalId, passwordHash) {
      await pool().query('UPDATE users SET password_hash = $2 WHERE principal_id = $1', [
        principalId,
        passwordHash,
      ]);
    },
  };
}
