import { describe, it, expect, vi, beforeEach } from "vitest";
import { webcrypto } from "node:crypto";
import { hashEmail, currentPeriod } from "../src/tester-portal.js";

const ORIGIN = "https://crp-company.github.io";
const WORKER_ORIGIN = "https://crp-tester-email.example.workers.dev";
const PROJECT = "crp-cuby-display";
const ADMIN_EMAIL = "staff@crp.com";
const TESTER_EMAIL = "alex@example.com";
const ADMIN_UID = "admin-uid";
const TESTER_UID = "uid_1";
const env = {
  RESEND_API_KEY: "re_test",
  ALLOWED_ORIGINS: ORIGIN,
  FIREBASE_PROJECT_ID: PROJECT,
  FIREBASE_SERVICE_ACCOUNT_JSON: "",
  ADMIN_EMAILS: ADMIN_EMAIL,
};

function encodeFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (k === "updateTime" || v === undefined) continue;
    if (v === null) out[k] = { nullValue: null };
    else if (typeof v === "boolean") out[k] = { booleanValue: v };
    else if (typeof v === "number") out[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else if (typeof v === "string") out[k] = { stringValue: v };
    else if (v instanceof Date) out[k] = { timestampValue: v.toISOString() };
    else if (Array.isArray(v)) out[k] = { arrayValue: { values: v.map((x) => encodeFields({ v: x }).v) } };
    else out[k] = { mapValue: { fields: encodeFields(v) } };
  }
  return out;
}

function decodeFields(fields) {
  const out = {};
  for (const [k, f] of Object.entries(fields || {})) {
    if ("stringValue" in f) out[k] = f.stringValue;
    else if ("integerValue" in f) out[k] = Number(f.integerValue);
    else if ("doubleValue" in f) out[k] = Number(f.doubleValue);
    else if ("booleanValue" in f) out[k] = f.booleanValue;
    else if ("timestampValue" in f) out[k] = f.timestampValue;
    else if ("nullValue" in f) out[k] = null;
    else if ("arrayValue" in f) out[k] = (f.arrayValue.values || []).map((v) => decodeFields({ v }).v);
    else if ("mapValue" in f) out[k] = decodeFields(f.mapValue.fields);
  }
  return out;
}

let store;
let worker;
let keyPair;
vi.stubGlobal("crypto", webcrypto);
const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

beforeEach(async () => {
  worker = (await import("../src/index.js")).default;
  store = new Map([
    [`testerIndex/${await hashEmail(TESTER_EMAIL)}`, { userId: TESTER_UID }],
    [
      `users/${TESTER_UID}`,
      {
        email: TESTER_EMAIL,
        displayName: "Alex Morgan",
        updateTime: "v1",
        tester: {
          id: "t_1",
          userId: TESTER_UID,
          name: "Alex Morgan",
          email: TESTER_EMAIL,
          testerNumber: 4,
          status: "accepted",
          active: true,
        },
      },
    ],
  ]);

  (await import("../src/auth.js")).__resetKeyCache();
  (await import("../src/oauth.js")).__resetTokenCache();
  keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
  env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    type: "service_account",
    project_id: PROJECT,
    client_email: "worker@crp-cuby-display.iam.gserviceaccount.com",
    private_key:
      "-----BEGIN PRIVATE KEY-----\n" +
      Buffer.from(pkcs8).toString("base64").replace(/(.{64})/g, "$1\n").trim() +
      "\n-----END PRIVATE KEY-----\n",
  });

  vi.stubGlobal("fetch", async (input, init = {}) => {
    const url = typeof input === "string" ? input : String(input.url || input);
    if (url.includes("robot/v1/metadata/x509")) {
      const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
      return new Response(
        JSON.stringify({
          k1:
            "-----BEGIN CERTIFICATE-----\n" +
            Buffer.from(spki).toString("base64").replace(/(.{64})/g, "$1\n").trim() +
            "\n-----END CERTIFICATE-----\n",
        }),
        { status: 200 },
      );
    }
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "stub", expires_in: 3600 }), { status: 200 });
    }
    if (url.includes(":beginTransaction")) return new Response(JSON.stringify({ transaction: "tx1" }), { status: 200 });
    if (url.includes(":rollback")) return new Response("{}", { status: 200 });
    if (url.includes(":commit")) {
      const body = JSON.parse(init.body || "{}");
      const writes = body.writes || [];
      for (const write of writes) {
        if (write.currentDocument?.exists === false) {
          const name = write.update.name;
          const storeKey = name.slice(name.indexOf("/documents/") + "/documents/".length);
          if (store.has(storeKey)) {
            return new Response(JSON.stringify({ error: { code: 409, status: "ALREADY_EXISTS" } }), { status: 409 });
          }
        }
      }
      for (const write of writes) {
        const name = write.update.name;
        const storeKey = name.slice(name.indexOf("/documents/") + "/documents/".length);
        store.set(storeKey, { ...decodeFields(write.update.fields), updateTime: `v${store.size + 1}` });
      }
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/documents/")) {
      const pathname = new URL(url).pathname;
      const path = pathname.slice(pathname.lastIndexOf("/documents/") + "/documents/".length);
      const method = (init.method || "GET").toUpperCase();
      const key = path.replace(/\/$/, "");

      if (method === "PATCH" || method === "POST") {
        const body = JSON.parse(init.body || "{}");
        if (url.includes("currentDocument.exists=false") && store.has(key)) {
          return new Response(JSON.stringify({ error: { code: 409, status: "ALREADY_EXISTS" } }), { status: 409 });
        }
        const existing = store.get(key) || {};
        store.set(key, { ...existing, ...decodeFields(body.fields), updateTime: `v${store.size + 1}` });
        return new Response(JSON.stringify({ name: key, fields: body.fields }), { status: 200 });
      }
      if (method === "DELETE") {
        store.delete(key);
        return new Response("{}", { status: 200 });
      }

      const segments = key.split("/").filter(Boolean);
      const isListing = method === "GET" && segments.length % 2 === 1;
      if (isListing) {
        const prefix = `${key}/`;
        const documents = [...store.entries()]
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
          .map(([k, v]) => ({ name: k, fields: encodeFields(v) }));
        return new Response(JSON.stringify({ documents }), { status: 200 });
      }
      const d = store.get(key);
      if (!d) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
      return new Response(JSON.stringify({ name: key, fields: encodeFields(d), updateTime: d.updateTime }), { status: 200 });
    }
    throw new Error("unexpected fetch: " + url);
  });
});


async function token({ uid = ADMIN_UID, email = ADMIN_EMAIL, admin = true } = {}) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" }));
  const payload = b64url(
    JSON.stringify({
      iss: `https://securetoken.google.com/${PROJECT}`,
      aud: PROJECT,
      sub: uid,
      user_id: uid,
      email,
      ...(admin ? { admin: true } : {}),
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${b64url(sig)}`;
}
const adminToken = () => token();
const testerToken = () => token({ uid: TESTER_UID, email: TESTER_EMAIL, admin: false });

const post = (path, authToken, body) =>
  worker.fetch(
    new Request(`${WORKER_ORIGIN}${path}`, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", Authorization: `Bearer ${authToken}` },
      body: JSON.stringify(body || {}),
    }),
    env,
  );

async function createPublished(kind, text) {
  const res = await post("/content-create", await adminToken(), { kind, text, status: "published" });
  expect(res.status).toBe(201);
  return (await res.json()).item;
}

describe("Questions & Updates Worker flow", () => {
  it("requires admin for create/list/update/delete routes", async () => {
    const asTester = await post("/content-create", await testerToken(), { kind: "question", text: "Nope?" });
    expect(asTester.status).toBe(403);
    const noAdminClaim = await post(
      "/content-list",
      await token({ uid: TESTER_UID, email: TESTER_EMAIL, admin: false }),
      {},
    );
    expect(noAdminClaim.status).toBe(403);
    const asTesterDelete = await post("/content-delete", await testerToken(), { id: "c_x" });
    expect(asTesterDelete.status).toBe(403);
  });

  it("hard-deletes a question with its responses and their Monthly Request credits, keeping no history", async () => {
    const question = await createPublished("question", "Delete me entirely?");
    const respond = await post("/question-response", await testerToken(), {
      questionId: question.id,
      text: "My answer, soon to be gone.",
    });
    expect(respond.status).toBe(201);

    const responseKey = `contentItems/${question.id}/responses/${TESTER_UID}`;
    const feedbackKey = `users/${TESTER_UID}/feedback/question_${question.id}`;
    expect(store.has(`contentItems/${question.id}`)).toBe(true);
    expect(store.has(responseKey)).toBe(true);
    expect(store.has(feedbackKey)).toBe(true);

    const before = await post("/tester-me", await testerToken(), {});
    expect((await before.json()).activity.submitted).toBe(1);

    const del = await post("/content-delete", await adminToken(), { id: question.id });
    expect(del.status).toBe(200);
    expect(await del.json()).toMatchObject({ ok: true, id: question.id, deleted: true });

    // Gone outright — the item, its response, and the credit it earned. No
    // archived copy and no delete-history doc is left behind anywhere.
    expect(store.has(`contentItems/${question.id}`)).toBe(false);
    expect(store.has(responseKey)).toBe(false);
    expect(store.has(feedbackKey)).toBe(false);
    expect([...store.keys()].some((k) => k.includes(question.id) && !k.startsWith("contentItems/"))).toBe(false);
    expect([...store.keys()].some((k) => /history|archive|deleted/i.test(k))).toBe(false);

    const after = await post("/tester-me", await testerToken(), {});
    const me = await after.json();
    expect(me.activity.submitted).toBe(0);
    expect(me.content).toHaveLength(0);

    // Deleting again (or a forged id) is a clean 404/400, never a second sweep.
    const again = await post("/content-delete", await adminToken(), { id: question.id });
    expect(again.status).toBe(404);
  });

  it("hard-deletes an update, which never had a response or a credit to remove", async () => {
    const update = await createPublished("update", "Temporary announcement.");
    const del = await post("/content-delete", await adminToken(), { id: update.id });
    expect(del.status).toBe(200);
    expect(store.has(`contentItems/${update.id}`)).toBe(false);

    const feedRes = await post("/content-feed", await testerToken(), {});
    const feed = await feedRes.json();
    expect(feed.items).toHaveLength(0);
  });

  it("shows testers only published items and marks answered state", async () => {
    const question = await createPublished("question", "Which area matters most?");
    await createPublished("update", "A new build is available.");
    await post("/content-create", await adminToken(), { kind: "question", text: "Draft secret", status: "draft" });

    const feedRes = await post("/content-feed", await testerToken(), {});
    expect(feedRes.status).toBe(200);
    const feed = await feedRes.json();
    expect(feed.items.map((i) => i.text)).toEqual(
      expect.arrayContaining(["Which area matters most?", "A new build is available."]),
    );
    expect(feed.items.map((i) => i.text)).not.toContain("Draft secret");
    expect(feed.items.find((i) => i.id === question.id)).toMatchObject({ kind: "question", answered: false });

    const meRes = await post("/tester-me", await testerToken(), {});
    const me = await meRes.json();
    expect(me.content).toHaveLength(2);
    expect(me.activity.submitted).toBe(0);
  });

  it("counts one saved question response as exactly one Monthly Request and rejects duplicates", async () => {
    const question = await createPublished("question", "What should we build next?");
    const first = await post("/question-response", await testerToken(), {
      questionId: question.id,
      text: "Dark mode first.",
    });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      ok: true,
      questionId: question.id,
      period: currentPeriod(),
    });

    const responseKey = `contentItems/${question.id}/responses/${TESTER_UID}`;
    const feedbackKey = `users/${TESTER_UID}/feedback/question_${question.id}`;
    expect(store.get(responseKey)).toMatchObject({ text: "Dark mode first.", period: currentPeriod() });
    expect(store.get(feedbackKey)).toMatchObject({
      body: "Dark mode first.",
      status: "submitted",
      period: currentPeriod(),
      contentKind: "question",
    });

    const duplicate = await post("/question-response", await testerToken(), {
      questionId: question.id,
      text: "Trying again should not count twice.",
    });
    expect(duplicate.status).toBe(409);

    const meRes = await post("/tester-me", await testerToken(), {});
    const me = await meRes.json();
    expect(me.activity.submitted).toBe(1);
    expect(me.content.find((i) => i.id === question.id)?.answered).toBe(true);
  });

  it("does not let updates create Monthly Request credit", async () => {
    const update = await createPublished("update", "Informational only.");
    const attempted = await post("/question-response", await testerToken(), {
      questionId: update.id,
      text: "Updates are not questions.",
    });
    expect(attempted.status).toBe(404);
    expect([...store.keys()].some((k) => k.startsWith(`users/${TESTER_UID}/feedback/`))).toBe(false);

    const meRes = await post("/tester-me", await testerToken(), {});
    const me = await meRes.json();
    expect(me.activity.submitted).toBe(0);
    expect(me.content.find((i) => i.id === update.id)).toMatchObject({ kind: "update", answered: false });
  });

  it("admin list includes responses and roster for answered/not-answered views", async () => {
    const question = await createPublished("question", "Pick one area.");
    await post("/question-response", await testerToken(), { questionId: question.id, text: "App." });

    const res = await post("/content-list", await adminToken(), {});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.testers).toEqual(
      expect.arrayContaining([expect.objectContaining({ userId: TESTER_UID, email: TESTER_EMAIL })]),
    );
    const found = body.questions.find((q) => q.id === question.id);
    expect(found.responses).toEqual([expect.objectContaining({ userId: TESTER_UID, text: "App." })]);
  });
});

