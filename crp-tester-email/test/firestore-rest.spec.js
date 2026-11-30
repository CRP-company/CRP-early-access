/**
 * Tests for the Firestore REST client, focused on the request shape.
 *
 * Regression: updateDocument() used to PATCH without an `updateMask`. The REST
 * API then treats the body as the whole document and deletes every field it
 * does not mention. Deciding a request sent only status/note/reviewedBy/
 * reviewedAt/updatedAt, which wiped the applicant's name, email, consent and
 * createdAt. Firestore excludes documents missing the orderBy field, so the
 * request vanished from the Admin Dashboard while the requestEmails dedupe
 * marker survived and still reported "you have already applied".
 *
 * These tests assert the URL that is built, because that is where the bug was.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createFirestore, encodeFields, decodeFields } from "../src/firestore-rest.js";
import * as oauth from "../src/oauth.js";

const SECRET = JSON.stringify({
  type: "service_account",
  project_id: "crp-cuby-display",
  client_email: "worker@crp-cuby-display.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nunused\n-----END PRIVATE KEY-----\n",
});

const PATH_PREFIX =
  "/v1/projects/crp-cuby-display/databases/(default)/documents";

let calls;

/** Stub fetch and the OAuth exchange, so nothing touches the network. */
function stub() {
  calls = [];
  vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
  vi.stubGlobal("fetch", async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response("{}", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  oauth.__resetTokenCache();
});

describe("updateDocument must send an updateMask", () => {
  it("includes every written field in updateMask.fieldPaths", async () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.updateDocument("requests", "req-1", {
      status: "rejected",
      note: null,
      reviewedBy: "uid-1",
    });

    const url = new URL(calls[0].url);
    expect(url.pathname).toBe(`${PATH_PREFIX}/requests/req-1`);
    expect(calls[0].init.method).toBe("PATCH");
    expect(url.searchParams.getAll("updateMask.fieldPaths").sort()).toEqual([
      "note",
      "reviewedBy",
      "status",
    ]);
  });

  it("keeps the existence precondition alongside the mask", async () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.updateDocument("requests", "req-1", { status: "approved" });

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("currentDocument.exists")).toBe("true");
    expect(url.searchParams.getAll("updateMask.fieldPaths")).toEqual(["status"]);
  });

  it("still honours an updateTime precondition (counter safety unchanged)", async () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.updateDocument(
      "meta",
      "testerCounter",
      { lastNumber: 2 },
      { updateTime: "2026-09-01T00:00:00.000Z" },
    );

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("currentDocument.updateTime")).toBe("2026-09-01T00:00:00.000Z");
    expect(url.searchParams.get("currentDocument.exists")).toBeNull();
    expect(url.searchParams.getAll("updateMask.fieldPaths")).toEqual(["lastNumber"]);
  });

  it("sends only the changed fields in the body", async () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.updateDocument("requests", "req-1", { status: "rejected", note: null });

    const body = JSON.parse(calls[0].init.body);
    // With the mask this is a merge: unlisted fields stay untouched.
    expect(Object.keys(body.fields).sort()).toEqual(["note", "status"]);
  });
});

describe("createDocument is unchanged", () => {
  it("still uses the exists=false precondition for atomic create", async () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.createDocument("users", "uid_1", { email: "a@example.com" });

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("currentDocument.exists")).toBe("false");
  });

  it("creates recurring financial records with exact 4-segment resource path under financials/recurring/items", async () => {
    calls = [];
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    const recId = "rec_1795867472430_6typd";

    const resourcePath = store.docPath("financials/recurring/items", recId);
    expect(resourcePath).toBe(
      `projects/crp-cuby-display/databases/(default)/documents/financials/recurring/items/${recId}`,
    );

    await store.createDocument("financials/recurring/items", recId, {
      description: "Cloud Hosting",
      amount: 45,
      frequency: "monthly",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe("PATCH");
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe(
      `/v1/projects/crp-cuby-display/databases/(default)/documents/financials/recurring/items/${recId}`,
    );
    expect(url.searchParams.get("currentDocument.exists")).toBe("false");
  });

  it("creates transaction financial records with exact 4-segment resource path under financials/transactions/items", async () => {
    calls = [];
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    const txId = "tx_1795880565895_4o5cp";

    const resourcePath = store.docPath("financials/transactions/items", txId);
    expect(resourcePath).toBe(
      `projects/crp-cuby-display/databases/(default)/documents/financials/transactions/items/${txId}`,
    );

    await store.createDocument("financials/transactions/items", txId, {
      type: "revenue",
      amount: 450,
      status: "paid",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe("PATCH");
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe(
      `/v1/projects/crp-cuby-display/databases/(default)/documents/financials/transactions/items/${txId}`,
    );
    expect(url.searchParams.get("currentDocument.exists")).toBe("false");
  });
});

describe("upsertDocument", () => {
  it("generates the exact Firestore document resource path following the required collection/document hierarchy", () => {
    const store = createFirestore(SECRET, "crp-cuby-display");
    const resourcePath = store.docPath("analytics/installations/history", "2026-05-03");
    expect(resourcePath).toBe(
      "projects/crp-cuby-display/databases/(default)/documents/analytics/installations/history/2026-05-03",
    );

    const docUrl = store.docName("analytics/installations/history", "2026-05-03");
    expect(docUrl).toBe(
      "https://firestore.googleapis.com/v1/projects/crp-cuby-display/databases/(default)/documents/analytics/installations/history/2026-05-03",
    );
  });

  it("rejects invalid odd-segment document paths before sending requests", async () => {
    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(
      store.upsertDocument("analytics/installations", "2026-05-03", { firstTimeInstalls: 10 }),
    ).rejects.toThrow(/Firestore document path must have an even number of segments/);
  });

  it("performs an unconditional upsert in a single PATCH request without currentDocument.exists", async () => {
    calls = [];
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.upsertDocument("analytics/installations/history", "2026-11-20", {
      firstTimeInstalls: 25,
      activeDeviceInstalls: 150,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe("PATCH");
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("currentDocument.exists")).toBeNull();
    expect(url.pathname).toBe(
      "/v1/projects/crp-cuby-display/databases/(default)/documents/analytics/installations/history/2026-11-20",
    );
    expect(url.searchParams.getAll("updateMask.fieldPaths").sort()).toEqual([
      "activeDeviceInstalls",
      "firstTimeInstalls",
    ]);

    const body = JSON.parse(calls[0].init.body);
    expect(body.fields.firstTimeInstalls.integerValue).toBe("25");
    expect(body.fields.activeDeviceInstalls.integerValue).toBe("150");
  });

  it("updates existing documents in one request without requiring create-then-update 409 fallback", async () => {
    calls = [];
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    const ok = await store.upsertDocument("analytics/installations/history", "2026-11-20", {
      firstTimeInstalls: 30,
    });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe("PATCH");
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("currentDocument.exists")).toBeNull();
  });

  it("does not accidentally delete unrelated fields because updateMask is explicitly passed", async () => {
    calls = [];
    const simulatedFirestoreDoc = {
      retainedField: "must_not_be_wiped",
      customMetadata: "keep_me",
      firstTimeInstalls: 10,
    };

    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async (url, init) => {
      calls.push({ url: String(url), init });
      const u = new URL(String(url));
      const mask = u.searchParams.getAll("updateMask.fieldPaths");
      const body = JSON.parse(init.body || "{}");
      const decodedPatch = decodeFields(body.fields || {});

      // Simulate official Firestore server update mask behavior:
      // Only fields present in updateMask are updated; others are retained!
      for (const field of mask) {
        if (decodedPatch[field] !== undefined) {
          simulatedFirestoreDoc[field] = decodedPatch[field];
        }
      }

      return new Response(JSON.stringify({ fields: encodeFields(simulatedFirestoreDoc) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.upsertDocument("analytics/installations/history", "2026-11-20", {
      firstTimeInstalls: 45,
    });

    expect(calls).toHaveLength(1);
    // Verified: unrelated fields were preserved by Firestore updateMask
    expect(simulatedFirestoreDoc.retainedField).toBe("must_not_be_wiped");
    expect(simulatedFirestoreDoc.customMetadata).toBe("keep_me");
    expect(simulatedFirestoreDoc.firstTimeInstalls).toBe(45);
  });

  it("update mask correctly covers every field in Google Play daily installation records", async () => {
    calls = [];
    stub();
    const dailyRecord = {
      date: "2026-11-20",
      firstTimeInstalls: 40,
      activeDeviceInstalls: 1200,
      uninstalls: 5,
      reinstalls: 0,
      netDeviceInstalls: 35,
      dailyUserInstalls: 38,
      dailyUserUninstalls: 4,
      installEvents: 42,
      source: "google_play_bulk_report",
      updatedAt: "2026-11-20T12:00:00.000Z",
    };

    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.upsertDocument("analytics/installations/history", "2026-11-20", dailyRecord);

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    const sentMask = url.searchParams.getAll("updateMask.fieldPaths").sort();
    const expectedFields = Object.keys(dailyRecord).sort();
    expect(sentMask).toEqual(expectedFields);
  });

  it("update mask covers every field in Google Play sync status and omits lastSuccessfulSync on failure", async () => {
    calls = [];
    stub();
    const failedStatus = {
      syncStatus: "failed",
      lastAttemptedSync: "2026-11-27T12:00:00.000Z",
      lastError: "GCS download timeout",
      bucket: "pubsite_prod_123",
      packageName: "com.crp.focus",
      filesDiscovered: 1,
      filesProcessed: 0,
      recordsImported: 0,
    };

    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.upsertDocument("analytics/syncStatus/services", "google_play", failedStatus);

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    const sentMask = url.searchParams.getAll("updateMask.fieldPaths");

    // lastSuccessfulSync MUST NOT be in updateMask on failure!
    expect(sentMask).not.toContain("lastSuccessfulSync");
    expect(sentMask).toContain("syncStatus");
    expect(sentMask).toContain("lastError");
  });

  it("throws clear error when upsert HTTP response is non-200", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response("Permission Denied", { status: 403 });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(
      store.upsertDocument("analytics/installations/history", "2026-11-20", { firstTimeInstalls: 10 }),
    ).rejects.toThrow(/upsert analytics\/installations\/history\/2026-11-20 failed \(403\)/);
  });
});

/**
 * Regression: the store must expose deleteDocument.
 *
 * removeTester() dropped the testerIndex pointer by calling store.deleteDocument,
 * but the REST client never defined it. The call threw TypeError, the caller's
 * catch swallowed it, and the fallback blanked the pointer to `userId: null`
 * instead — leaving a document that findTesterByEmail() reports as a stale
 * pre-migration record, so /tester-me answered 409 rather than 403 and the
 * removed tester could never sign in cleanly again. Production carried two such
 * pointers. The method being absent is the whole defect, so assert it is present.
 */
describe("deleteDocument", () => {
  it("issues a DELETE to the document path", async () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    await store.deleteDocument("testerIndex", "abc123");

    expect(calls[0].init.method).toBe("DELETE");
    expect(new URL(calls[0].url).pathname).toBe(
      `${PATH_PREFIX}/testerIndex/abc123`,
    );
  });

  it("surfaces a 404 as status 404 so callers can treat it as already gone", async () => {
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(store.deleteDocument("testerIndex", "missing")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("is actually exposed on the store the Worker uses", () => {
    stub();
    const store = createFirestore(SECRET, "crp-cuby-display");
    expect(typeof store.deleteDocument).toBe("function");
  });
});

describe("rejectRequestAndReleaseMarker", () => {
  function stubTransaction(markerRequestId, commitStatus = 200) {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, init });
      if (parsed.href.endsWith(":beginTransaction")) {
        return new Response(JSON.stringify({ transaction: "txn-1" }), { status: 200 });
      }
      if (parsed.pathname.endsWith("/requestEmails/hash-1")) {
        return new Response(JSON.stringify({
          fields: encodeFields({ requestId: markerRequestId }),
          updateTime: "marker-version-1",
        }), { status: 200 });
      }
      if (parsed.href.endsWith(":commit")) {
        return new Response(commitStatus === 200 ? "{}" : "conflict", { status: commitStatus });
      }
      if (parsed.href.endsWith(":rollback")) {
        return new Response("{}", { status: 200 });
      }
      throw new Error(`unexpected fetch: ${parsed.href}`);
    });
  }

  it("releases only a marker owned by the exact rejected request", async () => {
    stubTransaction("req-1");
    const store = createFirestore(SECRET, "crp-cuby-display");

    const result = await store.rejectRequestAndReleaseMarker({
      requestId: "req-1",
      requestUpdateTime: "request-version-1",
      patch: { status: "rejected", note: "reviewed" },
      markerCollection: "requestEmails",
      markerId: "hash-1",
    });

    expect(result.released).toBe(true);
    const markerRead = calls.find(({ init }) => !init.method);
    expect(markerRead.url.searchParams.get("transaction")).toBe("txn-1");
    const commitCall = calls.find(({ url }) => url.href.endsWith(":commit"));
    const writes = JSON.parse(commitCall.init.body).writes;
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      delete: "projects/crp-cuby-display/databases/(default)/documents/requestEmails/hash-1",
      currentDocument: { updateTime: "marker-version-1" },
    });
    expect(writes[0].currentDocument).toEqual({ updateTime: "request-version-1" });
    expect(writes[0].updateMask.fieldPaths).toEqual(["status", "note"]);
  });

  it("leaves another request's marker untouched", async () => {
    stubTransaction("req-2");
    const store = createFirestore(SECRET, "crp-cuby-display");

    const result = await store.rejectRequestAndReleaseMarker({
      requestId: "req-1",
      requestUpdateTime: "request-version-1",
      patch: { status: "rejected" },
      markerCollection: "requestEmails",
      markerId: "hash-1",
    });

    expect(result.released).toBe(false);
    const commitCall = calls.find(({ url }) => url.href.endsWith(":commit"));
    expect(JSON.parse(commitCall.init.body).writes).toHaveLength(1);
  });

  it("surfaces a concurrent version conflict without partially committing", async () => {
    stubTransaction("req-1", 409);
    const store = createFirestore(SECRET, "crp-cuby-display");

    await expect(store.rejectRequestAndReleaseMarker({
      requestId: "req-1",
      requestUpdateTime: "request-version-1",
      patch: { status: "rejected" },
      markerCollection: "requestEmails",
      markerId: "hash-1",
    })).rejects.toMatchObject({ status: 409 });
    expect(calls.some(({ url }) => url.href.endsWith(":rollback"))).toBe(true);
  });
});

describe("releaseRejectedRequestMarker", () => {
  function stubTransaction(requestStatus, markerRequestId, commitStatus = 200) {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, init });
      if (parsed.href.endsWith(":beginTransaction")) {
        return new Response(JSON.stringify({ transaction: "txn-retry" }), { status: 200 });
      }
      if (parsed.pathname.endsWith("/requests/req-1")) {
        return new Response(JSON.stringify({
          fields: encodeFields({ status: requestStatus }),
          updateTime: "request-version-1",
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith("/requestEmails/hash-1")) {
        return new Response(JSON.stringify({
          fields: encodeFields({ requestId: markerRequestId }),
          updateTime: "marker-version-2",
        }), { status: 200 });
      }
      if (parsed.href.endsWith(":commit")) {
        return new Response(commitStatus === 200 ? "{}" : "conflict", { status: commitStatus });
      }
      if (parsed.href.endsWith(":rollback")) {
        return new Response("{}", { status: 200 });
      }
      throw new Error(`unexpected fetch: ${parsed.href}`);
    });
  }

  it("deletes only the exact-owned marker and leaves the request untouched", async () => {
    stubTransaction("rejected", "req-1");
    const store = createFirestore(SECRET, "crp-cuby-display");

    const result = await store.releaseRejectedRequestMarker({
      requestId: "req-1",
      markerCollection: "requestEmails",
      markerId: "hash-1",
    });

    expect(result.released).toBe(true);
    const reads = calls.filter(({ init }) => !init.method);
    expect(reads).toHaveLength(2);
    expect(reads.every(({ url }) => url.searchParams.get("transaction") === "txn-retry")).toBe(true);
    const writes = JSON.parse(calls.find(({ url }) => url.href.endsWith(":commit")).init.body).writes;
    expect(writes).toEqual([{
      delete: "projects/crp-cuby-display/databases/(default)/documents/requestEmails/hash-1",
      currentDocument: { updateTime: "marker-version-2" },
    }]);
  });

  it("does not delete a marker owned by a newer request", async () => {
    stubTransaction("rejected", "req-2");
    const store = createFirestore(SECRET, "crp-cuby-display");

    const result = await store.releaseRejectedRequestMarker({
      requestId: "req-1",
      markerCollection: "requestEmails",
      markerId: "hash-1",
    });

    expect(result.released).toBe(false);
    expect(calls.some(({ url }) => url.href.endsWith(":commit"))).toBe(false);
    expect(calls.some(({ url }) => url.href.endsWith(":rollback"))).toBe(true);
  });

  it("refuses recovery when the request is not rejected", async () => {
    stubTransaction("approved", "req-1");
    const store = createFirestore(SECRET, "crp-cuby-display");

    await expect(store.releaseRejectedRequestMarker({
      requestId: "req-1",
      markerCollection: "requestEmails",
      markerId: "hash-1",
    })).rejects.toMatchObject({ status: 409 });
    expect(calls.some(({ url }) => url.href.endsWith(":commit"))).toBe(false);
    expect(calls.some(({ url }) => url.href.endsWith(":rollback"))).toBe(true);
  });
});

describe("project pinning still holds", () => {
  it("refuses a key for a different project", () => {
    const walletKey = JSON.stringify({ project_id: "crp-tester-card" });
    expect(() => createFirestore(walletKey, "crp-cuby-display")).toThrow(/crp-tester-card/);
  });

  it("requires FIREBASE_PROJECT_ID", () => {
    expect(() => createFirestore(SECRET, undefined)).toThrow(/FIREBASE_PROJECT_ID/);
  });
});

describe("encodeFields", () => {
  it("encodes the types the request documents use", () => {
    const encoded = encodeFields({
      name: "Amir",
      consent: true,
      count: 3,
      at: new Date("2026-09-01T00:00:00.000Z"),
      nothing: null,
    });
    expect(encoded.name.stringValue).toBe("Amir");
    expect(encoded.consent.booleanValue).toBe(true);
    expect(encoded.count.integerValue).toBe("3");
    expect(encoded.at.timestampValue).toBe("2026-09-01T00:00:00.000Z");
    expect(encoded.nothing.nullValue).toBeNull();
  });

  it("skips undefined so a mask entry never carries no value", () => {
    expect(encodeFields({ a: 1, b: undefined })).toEqual({ a: { integerValue: "1" } });
  });
});

describe("listCollection missing collection handling and error guards", () => {
  it("returns [] when Firestore returns 404 NOT_FOUND for an uncreated collection/subcollection", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response(
        JSON.stringify({
          error: {
            code: 404,
            message: 'Document "projects/crp-cuby-display/databases/(default)/documents/financials/transactions" not found.',
            status: "NOT_FOUND",
          },
        }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    const result = await store.listCollection("financials/transactions");
    expect(result).toEqual([]);
  });

  it("throws on authentication failure (401)", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(store.listCollection("financials/transactions")).rejects.toThrow(
      /Firestore list failed \(401\)/,
    );
  });

  it("throws on permission failure (403)", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(store.listCollection("financials/transactions")).rejects.toThrow(
      /Firestore list failed \(403\)/,
    );
  });

  it("throws on server error (500)", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response("Internal Server Error", { status: 500 });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(store.listCollection("financials/transactions")).rejects.toThrow(
      /Firestore list failed \(500\)/,
    );
  });

  it("throws on non-JSON 404 (e.g. gateway or edge proxy 404)", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response("<html><body>404 Not Found</body></html>", {
        status: 404,
        headers: { "Content-Type": "text/html" },
      });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(store.listCollection("financials/transactions")).rejects.toThrow(
      /Firestore list failed \(404\): non-JSON 404 response/,
    );
  });

  it("throws on 404 with unexpected JSON format", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response(JSON.stringify({ error: { code: 404, status: "UNEXPECTED" } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    await expect(store.listCollection("financials/transactions")).rejects.toThrow(
      /Firestore list failed \(404\)/,
    );
  });

  it("lists and decodes documents when collection exists", async () => {
    calls = [];
    vi.spyOn(oauth, "getAccessToken").mockResolvedValue("stub-token");
    vi.stubGlobal("fetch", async () => {
      return new Response(
        JSON.stringify({
          documents: [
            {
              name: `projects/crp-cuby-display/databases/(default)/documents/financials/transactions/tx_1`,
              fields: encodeFields({ amount: 150, status: "paid" }),
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const store = createFirestore(SECRET, "crp-cuby-display");
    const result = await store.listCollection("financials/transactions");
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("tx_1");
    expect(result[0].amount).toBe(150);
    expect(result[0].status).toBe("paid");
  });
});
