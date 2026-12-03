import { METHODS } from 'node:http';
import { Router, type Request, type RequestHandler, type RouterOptions } from 'express';
import { logger } from '../config/logger.js';
import { can, type Principal } from '../permissions/index.js';
import { getPolicy } from '../permissions/catalog.js';
import { PERMISSION_KEY_PATTERN } from '../permissions/policy.js';
import { HttpError } from './errors.js';

/*
 * Authorisation middleware. Deny by default:
 * - no principal on the request (not signed in, or disabled)  -> 401
 * - signed in, but no matching permission (or an unknown one) -> 403
 * - a route in a `secureRouter()` that names no permission     -> refused when it is registered
 *
 * Contract with the session middleware (task 1.3): before the module routers run, set
 * `req.principal = await loadPrincipal(id)` (from src/permissions) when the session is valid.
 * Leave it unset or null otherwise. Only principals made by loadPrincipal carry permissions.
 */

declare module 'express-serve-static-core' {
  interface Request {
    /** Who is making the request. Set by the session middleware; null or unset means anonymous. */
    principal?: Principal | null;
  }
}

/** Marks a handler as an access decision, so secureRouter accepts it as a route's first handler. */
const GATE = Symbol('authz.gate');
/** Marks routers built by secureRouter(), so they may be mounted inside each other. */
const SECURE = Symbol('authz.secureRouter');

function tag<T extends object>(target: T, mark: symbol): T {
  Object.defineProperty(target, mark, { value: true });
  return target;
}

function isTagged(value: unknown, mark: symbol): boolean {
  return (
    typeof value === 'function' && (value as unknown as Record<symbol, unknown>)[mark] === true
  );
}

/** Every permission name a route has asked for, so startup can catch typos. */
const requested = new Set<string>();

/**
 * Call once at startup, after the modules are mounted: builds the policy (a malformed
 * permissions.ts stops the app from booting) and throws if any route names a permission
 * that no module declares (a typo that would otherwise be a silent 403 for everyone).
 */
export async function verifyPermissionsAtStartup(
  getDeclared: () => Promise<ReadonlySet<string>> = async () => (await getPolicy()).declared,
): Promise<void> {
  const declared = await getDeclared();
  const unknown = [...requested].filter((p) => !declared.has(p)).sort();
  if (unknown.length > 0) {
    throw new Error(`Routes name permissions no module declares: ${unknown.join(', ')}`);
  }
}

function gate(anyOf: readonly string[]): RequestHandler {
  if (anyOf.length === 0) throw new TypeError('Name at least one permission');
  for (const permission of anyOf) {
    if (typeof permission !== 'string' || !PERMISSION_KEY_PATTERN.test(permission)) {
      throw new TypeError(`Invalid permission name: ${JSON.stringify(permission)}`);
    }
  }
  for (const permission of anyOf) requested.add(permission);

  const handler: RequestHandler = (req, res, next) => {
    const principal = req.principal;
    if (!principal) {
      // A browser asking for a page goes to the sign-in page; API callers get the 401.
      if (req.method === 'GET' && req.accepts(['json', 'html']) === 'html') {
        res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
        return;
      }
      next(new HttpError(401, 'Sign in to continue'));
      return;
    }
    if (!anyOf.some((permission) => can(principal, permission))) {
      logger.warn('permission denied', {
        principalId: principal.id,
        permission: anyOf.join(' | '),
        method: req.method,
        path: req.originalUrl.split('?')[0],
      });
      next(new HttpError(403, 'You do not have permission to do that'));
      return;
    }
    next();
  };
  return tag(handler, GATE);
}

/** Lets the request through only if the principal holds this permission. */
export function requirePermission(permission: string): RequestHandler {
  return gate([permission]);
}

/**
 * Lets the request through if the principal holds at least one of these permissions.
 * For routes like "read a case" (`case:read:own` or `case:read:all`), where the handler then
 * narrows the data with `can()`.
 */
export function requireAnyPermission(...permissions: [string, ...string[]]): RequestHandler {
  return gate(permissions);
}

/** The explicit opt-out for public routes (login page, health check). Grep for it in review. */
export function allowAnonymous(): RequestHandler {
  return tag<RequestHandler>((_req, _res, next) => next(), GATE);
}

/** The principal on a request that passed a permission check; 401 if there is none. */
export function principalOf(req: Request): Principal {
  if (!req.principal) throw new HttpError(401, 'Sign in to continue');
  return req.principal;
}

const ROUTE_METHODS = [...METHODS.map((m) => m.toLowerCase()), 'all'];

function assertGated(method: string, path: unknown, handlers: unknown[]): void {
  if (!isTagged(handlers.flat(Infinity)[0], GATE)) {
    throw new Error(
      `${method.toUpperCase()} ${String(path)}: the first handler must be ` +
        'requirePermission(...), requireAnyPermission(...) or allowAnonymous()',
    );
  }
}

/** Wraps every method of a router or route so its handlers must start with a gate. */
function guardMethods(target: object, pathOf: (args: unknown[]) => unknown, skip: number): void {
  const methods = target as unknown as Record<string, unknown>;
  for (const method of ROUTE_METHODS) {
    const original = methods[method];
    if (typeof original !== 'function') continue;
    methods[method] = (...args: unknown[]) => {
      assertGated(method, pathOf(args), args.slice(skip));
      return (original as (...a: unknown[]) => unknown).apply(target, args);
    };
  }
}

/**
 * An Express router that refuses, when the route is registered, any route whose first handler
 * is not requirePermission(...), requireAnyPermission(...) or allowAnonymous(). So an
 * unannotated route never exists, and a mistake fails at startup instead of serving data.
 *
 * - `use()` accepts only those gates or other secure routers: plain middleware there would run
 *   before any permission check. Put per-route middleware (uploads etc.) after the gate.
 * - `param()` is refused for the same reason: its callbacks run before the route's gate.
 */
export function secureRouter(options?: RouterOptions): Router {
  const router = Router(options);
  const target = router as unknown as Record<string, unknown>;

  // router.get(path, ...) checks before it creates the route; router.route(path).get(...) too.
  guardMethods(router, (args) => args[0], 1);
  const route = router.route.bind(router);
  target.route = (path: string) => {
    const created = route(path);
    guardMethods(created, () => path, 0);
    return created;
  };

  const use = router.use.bind(router) as (...args: unknown[]) => unknown;
  target.use = (...args: unknown[]) => {
    for (const arg of args.flat(Infinity)) {
      if (typeof arg === 'function' && !isTagged(arg, GATE) && !isTagged(arg, SECURE)) {
        throw new Error(
          'secureRouter.use() only accepts permission gates or other secure routers; ' +
            'put other middleware after the gate on each route',
        );
      }
    }
    use(...args);
    return router;
  };

  target.param = () => {
    throw new Error('secureRouter.param() is not allowed: it runs before the permission check');
  };

  return tag(router, SECURE);
}

/** True for routers made by secureRouter(). For the module loader to refuse anything else. */
export function isSecureRouter(value: unknown): boolean {
  return isTagged(value, SECURE);
}
