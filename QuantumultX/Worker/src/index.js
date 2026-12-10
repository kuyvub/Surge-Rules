import { QX_TEMPLATE } from "./template.generated.js";

const REQUIRED_SECRETS = [
  "ACCESS_TOKEN",
  "QX_SUB_PRIMARY",
  "QX_SUB_BACKUP",
  "QX_CA_PASSPHRASE",
  "QX_CA_P12",
];

const TEMPLATE_KEYS = REQUIRED_SECRETS.filter((key) => key !== "ACCESS_TOKEN");

const ALLOWED_PATHS = new Set([
  "/",
  "/qx.conf",
  "/QuantumultX.conf",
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
  if (queryToken) return queryToken;

  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return "";
}

export function renderProfile(template, env) {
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
    output = output.split(marker).join(value);
  }

  const unresolved = output.match(/\{\{[A-Z0-9_]+\}\}/g);
  if (unresolved) {
    return { ok: false, unresolved: [...new Set(unresolved)] };
  }

  return { ok: true, body: output };
}

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { ...NO_STORE_HEADERS, Allow: "GET, HEAD" },
      });
    }

    const url = new URL(request.url);
    if (!ALLOWED_PATHS.has(url.pathname)) {
      return new Response("Not Found", { status: 404, headers: NO_STORE_HEADERS });
    }

    const expectedToken = typeof env.ACCESS_TOKEN === "string" ? env.ACCESS_TOKEN.trim() : "";
    if (!expectedToken) {
      return new Response("Worker misconfigured: missing ACCESS_TOKEN", {
        status: 500,
        headers: { ...NO_STORE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const token = extractToken(request, url);
    if (!token || !(await constantTimeEqual(token, expectedToken))) {
      return new Response("Not Found", { status: 404, headers: NO_STORE_HEADERS });
    }

    const result = renderProfile(QX_TEMPLATE, env);
    if (!result.ok) {
      const detail = result.missing
        ? `Missing Cloudflare Secrets: ${result.missing.join(", ")}`
        : `Unresolved placeholders: ${result.unresolved.join(", ")}`;
      return new Response(detail, {
        status: 500,
        headers: { ...NO_STORE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const filename = String(env.PROFILE_FILENAME || "QuantumultX.conf").replace(/["\r\n]/g, "");
    const headers = {
      ...NO_STORE_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `inline; filename="${filename}"`,
    };

    return new Response(request.method === "HEAD" ? null : result.body, {
      status: 200,
      headers,
    });
  },
};
