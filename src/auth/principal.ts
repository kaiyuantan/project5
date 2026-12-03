/**
 * The signed-in caller. Set on `req.principal` by the session middleware (see `createAuth`)
 * and read by `can()` (task 1.4). Code checks permissions derived from `roles`, never the
 * role names themselves.
 *
 * `req.principal` is `undefined` for anonymous requests, expired sessions and disabled
 * principals, so "no principal" always means "deny".
 */
export interface Principal {
  /** `principals.id` (uuid). */
  readonly id: string;
  /** `principals.type`: `user` now, `service` later. */
  readonly type: 'user' | 'service';
  readonly displayName: string;
  /** `principal_roles.role_key` values, sorted. Map them to permissions; never compare them in routes. */
  readonly roles: readonly string[];
}

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by the session middleware when the request carries a valid session. */
    principal?: Principal;
  }
}
