import { SURGE_TEMPLATE } from "./template.generated.js";

const REQUIRED_SECRETS = [
  "ACCESS_TOKEN",
  "SURGE_API_PASSWORD",
  "US_RESIDENTIAL_HOST",
  "US_RESIDENTIAL_PORT",
  "US_RESIDENTIAL_USER",
  "US_RESIDENTIAL_PASS",
  "ALIYUN_VPN_IP",
  "ALIYUN_VPN_PORT",
  "ALIYUN_VPN_PSK",
  "ALIYUN_ECS_TEST_IP",
  "ALIYUN_ECS_ASR_IP",
  "ALIYUN_ECS_APP_IP",
  "SUB_PRIMARY",
  "SUB_BACKUP",
  "SUB_DISASTER",
  "SUB_FALLBACK",
  "CA_PASSPHRASE",
  "CA_P12",
];

const TEMPLATE_KEYS = REQUIRED_SECRETS.filter((key) => key !== "ACCESS_TOKEN");

const ALLOWED_PATHS = new Set([
  "/",
  "/surge.conf",
  "/Surge-Family.conf",
  "/Surge-Family_Remote.conf",
]);

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  "X-Robots-Tag": "noindex, nofollow",
};

async function sha256Bytes(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest);
}

async function constantTimeEqual(a, b) {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

function extractToken(request, url) {
  const queryToken = url.searchParams.get("token");
  if (queryToken) return { token: queryToken, fromQuery: true };

  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) {
    const bearer = auth.slice(7).trim();
    if (bearer) return { token: bearer, fromQuery: false };
  }
  return { token: "", fromQuery: false };
}

function buildManagedHeader(url, token, env) {
  const intervalRaw = Number.parseInt(String(env.MANAGED_INTERVAL ?? "86400"), 10);
  const interval = Number.isFinite(intervalRaw) && intervalRaw >= 60 ? intervalRaw : 86400;
  const strict = String(env.MANAGED_STRICT ?? "false").toLowerCase() === "true" ? "true" : "false";

  const baseOrigin = env.PUBLIC_BASE_URL
    ? String(env.PUBLIC_BASE_URL).replace(/\/+$/, "")
    : url.origin;
  const canonicalUrl = `${baseOrigin}${url.pathname}?token=${encodeURIComponent(token)}`;
  return `#!MANAGED-CONFIG ${canonicalUrl} interval=${interval} strict=${strict}`;
}

export function renderProfile(template, env, managedHeader) {
  const missing = REQUIRED_SECRETS.filter((key) => {
    const val = env[key];
    return typeof val !== "string" || val.trim() === "";
  });
  if (missing.length > 0) {
    return { ok: false, missing };
  }

  let output = template;
  for (const key of TEMPLATE_KEYS) {
    const marker = `{{${key}}}`;
    const value = env[key].trim();
    // Use split/join so special `$` sequences in passwords or URLs are never interpreted.
    output = output.split(marker).join(value);
  }

  const unresolved = output.match(/\{\{[A-Z0-9_]+\}\}/g);
  if (unresolved) {
    return { ok: false, unresolved: [...new Set(unresolved)] };
  }

  const finalBody = `${managedHeader}\n${output.replace(/^\r?\n+/, "")}`;
  return { ok: true, body: finalBody };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const respond = (body, options, reason) => {
      const response = new Response(body, options);
      console.log({
        event: "profile_request",
        method: request.method,
        host: url.hostname,
        path: url.pathname,
        status: response.status,
        reason,
        client_ip: request.headers.get("CF-Connecting-IP") || null,
        user_agent: request.headers.get("User-Agent") || null,
        ray_id: request.headers.get("CF-Ray") || null,
        country: request.cf?.country || null,
        asn: request.cf?.asn || null,
        colo: request.cf?.colo || null,
      });
      return response;
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      return respond("Method Not Allowed", {
        status: 405,
        headers: { ...NO_STORE_HEADERS, Allow: "GET, HEAD" },
      }, "method_not_allowed");
    }

    if (!ALLOWED_PATHS.has(url.pathname)) {
      return respond("Not Found", { status: 404, headers: NO_STORE_HEADERS }, "path_not_allowed");
    }

    const expectedToken = typeof env.ACCESS_TOKEN === "string" ? env.ACCESS_TOKEN.trim() : "";
    if (!expectedToken) {
      return respond("Worker misconfigured: missing ACCESS_TOKEN", {
        status: 500,
        headers: { ...NO_STORE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      }, "missing_access_token");
    }

    const { token } = extractToken(request, url);
    if (!token || !(await constantTimeEqual(token, expectedToken))) {
      return respond("Not Found", { status: 404, headers: NO_STORE_HEADERS }, token ? "invalid_token" : "missing_token");
    }

    const managedHeader = buildManagedHeader(url, token, env);
    const result = renderProfile(SURGE_TEMPLATE, env, managedHeader);
    if (!result.ok) {
      const detail = result.missing
        ? `Missing Cloudflare Secrets: ${result.missing.join(", ")}`
        : `Unresolved placeholders: ${result.unresolved.join(", ")}`;
      return respond(detail, {
        status: 500,
        headers: { ...NO_STORE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      }, "profile_misconfigured");
    }

    const filename = String(env.PROFILE_FILENAME || "Surge-Family.conf").replace(/["\r\n]/g, "");
    const headers = {
      ...NO_STORE_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `inline; filename="${filename}"`,
    };

    return respond(request.method === "HEAD" ? null : result.body, {
      status: 200,
      headers,
    }, "authorized");
  },
};
