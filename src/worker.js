import { handle, runScheduled, applyUpdates } from "./api.js";
import { d1, sqlKv, ensureSchema, importOnce, upgradeData, snapshot } from "./db.js";
import UPDATES from "./updates.js";
import { makeCategorizer } from "./categorize.js";
import { loadSeed } from "../public/lib/plan.js";
import { unb64u } from "./push.js";
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(unb64u(s)));
async function accessEmail(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;
  try {
    const [h, p, s] = token.split(".");
    const header = b64urlJson(h);
    const claims = b64urlJson(p);
    const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
    const res = await fetch(`${issuer}/cdn-cgi/access/certs`, { cf: { cacheTtl: 3600, cacheEverything: true } });
    const jwk = (await res.json()).keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64u(s), new TextEncoder().encode(`${h}.${p}`));
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return valid && aud.includes(env.ACCESS_AUD) && claims.iss === issuer && claims.exp > Date.now() / 1e3 ? claims.email || "signed-in" : null;
  } catch {
    return null;
  }
}
const today = () => (new Date()).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const started = new WeakMap();
async function context(env, cf) {
  const db = d1(env.DB);
  if (!started.has(env.DB)) {
    started.set(env.DB, (async () => {
      await ensureSchema(db);
      if (!await db.first("SELECT v FROM meta WHERE k = 'imported'")) {
        const fromAssets = (path) => env.ASSETS.fetch(new Request(`https://assets.local/${path}`)).then((r) => {
          if (!r.ok) throw new Error(`${path}: ${r.status}`);
          return r.text();
        });
        const seed = await loadSeed(fromAssets).catch(() => null);
        const rules = seed?.profile?.categoryRules || {};
        await importOnce(db, { seed, legacyKv: env.PUSH, today: today(), categorize: makeCategorizer(rules, seed?.transactions || []) });
      }
      try {
        if (await upgradeData(db)) await snapshot(db, today());
      } catch (e) {
        console.error("data changes not made:", e);
      }
      try {
        await applyUpdates({ db, kv: sqlKv(db), env, today }, UPDATES);
      } catch (e) {
        console.error("screenshot updates not applied:", e);
      }
    })().catch((e) => {
      started.delete(env.DB);
      throw e;
    }));
  }
  await started.get(env.DB);
  return { db, kv: sqlKv(db), env, today, defer: (p) => cf?.waitUntil?.(p) };
}
var worker_default = {
  async fetch(request, env, cf) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/data/")) return new Response("Not found", { status: 404 });
    if (url.pathname.startsWith("/api/")) {
      let ctx;
      try {
        ctx = await context(env, cf);
      } catch (e) {
        console.error("start:", e);
        return new Response(
          JSON.stringify({ error: `The server couldn\u2019t start: ${String(e?.message || e).slice(0, 200)}` }),
          { status: 500, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
        );
      }
      const dev = env.DEV_AUTH === "1" && ["localhost", "127.0.0.1"].includes(url.hostname);
      return handle(request, { ...ctx, accessEmail: await accessEmail(request, env), devEmail: dev ? "dev@localhost" : null });
    }
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    out.headers.set("Cache-Control", "no-store");
    out.headers.set("X-Robots-Tag", "noindex");
    out.headers.set("X-Frame-Options", "DENY");
    out.headers.set("X-Content-Type-Options", "nosniff");
    out.headers.set("Referrer-Policy", "same-origin");
    return out;
  },
  async scheduled(event, env, cf) {
    const ctx = await context(env, cf);
    cf.waitUntil(runScheduled(ctx, new Date(event.scheduledTime)));
  }
};
export {
  worker_default as default
};
