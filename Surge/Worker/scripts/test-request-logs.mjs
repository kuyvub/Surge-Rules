import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import worker from "../src/index.js";

// Match the Cloudflare Web Crypto extension used by the existing handler.
crypto.subtle.timingSafeEqual = timingSafeEqual;

const source = await (await import("node:fs/promises")).readFile(new URL("../src/index.js", import.meta.url), "utf8");
const required = source.match(/const REQUIRED_SECRETS = \[([\s\S]*?)\];/)[1].match(/"[A-Z0-9_]+"/g).map((s) => JSON.parse(s));
const env = Object.fromEntries(required.map((key) => [key, `private-${key}`]));
env.ACCESS_TOKEN = "private-valid-token";
const originalLog = console.log;
const records = [];
console.log = (record) => records.push(record);

async function check({ path = "/Surge-Family.conf", query = "", method = "GET", headers = {}, settings = env, status, reason }) {
  const req = new Request(`https://example.com${path}${query}`, {
    method,
    headers: { "CF-Connecting-IP": "192.0.2.10", "User-Agent": "Surge-logging-test", "CF-Ray": "test-ray", ...headers },
  });
  Object.defineProperty(req, "cf", { value: { country: "SG", asn: 64500, colo: "SIN" } });
  const before = records.length;
  const response = await worker.fetch(req, settings);
  assert.equal(response.status, status);
  assert.equal(records.length, before + 1);
  assert.deepEqual(records.at(-1), {
    event: "profile_request", method, host: "example.com", path, status, reason,
    client_ip: "192.0.2.10", user_agent: "Surge-logging-test", ray_id: "test-ray", country: "SG", asn: 64500, colo: "SIN",
  });
  const serialized = JSON.stringify(records.at(-1));
  for (const value of [...Object.values(env), "private-wrong-token", "private-cookie", "private-query-value"]) {
    assert.ok(!serialized.includes(value), "Logs must exclude credentials and query parameters");
  }
  if (status === 200 && method === "GET") {
    const body = await response.text();
    assert.ok(body.startsWith("#!MANAGED-CONFIG "));
    assert.ok(body.includes("interval=86400 strict=false"));
    assert.ok(!body.includes("{{"));
  }
  if (method === "HEAD") assert.equal(await response.text(), "");
  return response;
}

try {
  await check({ path: "/.env", query: "?token=private-valid-token", status: 404, reason: "path_not_allowed" });
  await check({ status: 404, reason: "missing_token" });
  await check({ query: "?token=private-wrong-token", status: 404, reason: "invalid_token" });
  await check({ query: "?token=private-valid-token&other=private-query-value", headers: { Cookie: "private-cookie" }, status: 200, reason: "authorized" });
  await check({ headers: { Authorization: "Bearer private-valid-token" }, status: 200, reason: "authorized" });
  await check({ method: "HEAD", query: "?token=private-valid-token", status: 200, reason: "authorized" });
  const unsupported = await check({ method: "POST", status: 405, reason: "method_not_allowed" });
  assert.equal(unsupported.headers.get("Allow"), "GET, HEAD");
  await check({ settings: { ...env, ACCESS_TOKEN: "" }, status: 500, reason: "missing_access_token" });
  await check({ query: "?token=private-valid-token", settings: { ...env, CA_P12: "" }, status: 500, reason: "profile_misconfigured" });
} finally {
  console.log = originalLog;
}
console.log(`Passed ${records.length} request logging checks, including credential redaction and GET/HEAD behavior.`);
