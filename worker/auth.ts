import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface AuthenticatedUser {
  email: string;
  sub: string;
  mode: "access" | "local-dev";
}

export interface AuthEnv {
  ACCESS_ISSUER?: string;
  ACCESS_AUD?: string;
  SERVICE_TOKEN_EMAIL?: string;
  LOCAL_DEV_USER?: string;
}

export interface AuthOptions {
  /** Test hook to supply a local RS256 key resolver instead of fetching remote JWKS. */
  getKey?: JWTVerifyGetKey;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getRemoteJwks(issuer: string) {
  const normalized = issuer.replace(/\/+$/, "");
  let jwks = jwksCache.get(normalized);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${normalized}/cdn-cgi/access/certs`));
    jwksCache.set(normalized, jwks);
  }
  return jwks;
}

function extractCookieToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === "CF_Authorization") {
      const value = part.slice(idx + 1).trim();
      try {
        return value ? decodeURIComponent(value) : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function extractAccessJwt(request: Request): string | null {
  const headerToken = request.headers.get("Cf-Access-Jwt-Assertion")?.trim();
  if (headerToken) return headerToken;
  return extractCookieToken(request.headers.get("Cookie"));
}

export function isLocalRequestHost(request: Request): boolean {
  let hostname: string;
  try {
    hostname = new URL(request.url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

/**
 * Authenticates an incoming request.
 * - Whenever ACCESS_ISSUER is configured, strictly verifies RS256 Access JWT and fails closed.
 * - Never trusts raw email headers.
 * - Allows LOCAL_DEV_USER only when ACCESS_ISSUER is unset AND request host is local.
 */
export async function authenticateRequest(
  request: Request,
  env: AuthEnv,
  options: AuthOptions = {},
): Promise<AuthenticatedUser | null> {
  const issuer = (env.ACCESS_ISSUER ?? "").trim();
  const audience = (env.ACCESS_AUD ?? "").trim();

  if (issuer.length > 0) {
    if (!audience) return null;
    const token = extractAccessJwt(request);
    if (!token) return null;

    try {
      const keyResolver = options.getKey ?? getRemoteJwks(issuer);
      const { payload } = await jwtVerify(token, keyResolver, {
        algorithms: ["RS256"],
        issuer: issuer.replace(/\/+$/, ""),
        audience,
      });

      const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
      // Access checks client credentials at the edge. Only trust signed identity claims.
      const service = typeof payload.common_name === "string" && payload.common_name.trim();
      const email = typeof payload.email === "string" ? payload.email.trim() : "";
      if (typeof payload.exp !== "number" || typeof payload.iat !== "number" || !sub) {
        return null;
      }
      if (!email && service && env.SERVICE_TOKEN_EMAIL?.trim()) {
        return { email: env.SERVICE_TOKEN_EMAIL.trim(), sub, mode: "access" };
      }
      if (!email) return null;

      return { email, sub, mode: "access" };
    } catch {
      return null;
    }
  }

  const localUser = (env.LOCAL_DEV_USER ?? "").trim();
  if (localUser.length > 0 && isLocalRequestHost(request)) {
    return {
      email: localUser,
      sub: "local-dev",
      mode: "local-dev",
    };
  }

  return null;
}
