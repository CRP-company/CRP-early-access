/**
 * Questions & Updates for the tester dashboard.
 *
 * Content lives in `contentItems`, with kind "question" or "update". A
 * question owns a `responses` subcollection keyed by responder user id, so
 * one response per tester is structural.
 *
 * Monthly Requests need no parallel counter: /tester-me already counts the
 * tester's feedback docs with the current period. A successful question
 * response creates one deterministic feedback doc in the same transaction as
 * the response claim. Updates never create feedback.
 */
import { currentPeriod } from "./tester-portal.js";

export const CONTENT_COLLECTION = "contentItems";
export const RESPONSES_SUBCOLLECTION = "responses";
export const CONTENT_KINDS = Object.freeze(["question", "update"]);
// Only draft/published exist. An item leaves the dashboard by being deleted
// (see deleteContentItem) — there is no archived state and no delete history.
export const CONTENT_STATUSES = Object.freeze(["draft", "published"]);
export const CONTENT_TEXT_MAX = 4000;
export const CONTENT_RESPONSE_MAX = 2000;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export class ContentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cleanText(value, { field = "text", max = CONTENT_TEXT_MAX } = {}) {
  if (typeof value !== "string") throw new ContentError(400, `${field} is required.`);
  const text = value.trim();
  if (text.length < 1 || text.length > max) {
    throw new ContentError(400, `${field} must be 1-${max} characters.`);
  }
  return text;
}

function cleanImageUrl(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) {
    throw new ContentError(400, "imageUrl is invalid.");
  }
  let url;
  try { url = new URL(value); } catch { throw new ContentError(400, "imageUrl must be a valid URL."); }
  if (url.protocol !== "https:") {
    throw new ContentError(400, "imageUrl must use https.");
  }
  return url.toString();
}

function cleanImagePath(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 512) {
    throw new ContentError(400, "imagePath is invalid.");
  }
  const path = value.trim().replace(/^\/+/, "");
  if (!path || path.includes("..") || path.includes("//")) {
    throw new ContentError(400, "imagePath is invalid.");
  }
  return path;
}

export function validateContentInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ContentError(400, "Body must be a JSON object.");
  }
  if (!CONTENT_KINDS.includes(body.kind)) {
    throw new ContentError(400, "kind must be question or update.");
  }
  const status = body.status === undefined ? "published" : body.status;
  if (!CONTENT_STATUSES.includes(status)) {
    throw new ContentError(400, "status must be draft or published.");
  }
  return {
    kind: body.kind,
    text: cleanText(body.text),
    imageUrl: cleanImageUrl(body.imageUrl),
    imagePath: cleanImagePath(body.imagePath),
    status,
  };
}

export function validateContentPatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ContentError(400, "Body must be a JSON object.");
  }
  if (!CONTENT_STATUSES.includes(body.status)) {
    throw new ContentError(400, "status must be draft or published.");
  }
  const patch = { status: body.status, updatedAt: new Date() };
  if (body.text !== undefined) patch.text = cleanText(body.text);
  if (body.imageUrl !== undefined) patch.imageUrl = cleanImageUrl(body.imageUrl);
  if (body.imagePath !== undefined) patch.imagePath = cleanImagePath(body.imagePath);
  return patch;
}

export function validateQuestionResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ContentError(400, "Body must be a JSON object.");
  }
  return {
    text: cleanText(body.text ?? body.body, { field: "response", max: CONTENT_RESPONSE_MAX }),
  };
}

export function sortContentNewest(items) {
  return [...items].sort((a, b) =>
    String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
  );
}


export function publicContentItem(item) {
  return {
    id: item.id,
    kind: item.kind,
    text: item.text,
    imageUrl: item.imageUrl || null,
    imagePath: item.imagePath || null,
    // Items archived before hard-delete existed read back as drafts: still
    // hidden from testers, but offer Publish/Delete instead of a dead state.
    status: item.status === "published" ? "published" : "draft",
    createdAt: item.createdAt || null,
    updatedAt: item.updatedAt || null,
    publishedAt: item.publishedAt || null,
  };
}

export async function listContentItems(store, { publishedOnly = false } = {}) {
  const items = await store.listCollection(CONTENT_COLLECTION);
  const visible = publishedOnly ? items.filter((item) => item.status === "published") : items;
  return sortContentNewest(visible).map(publicContentItem);
}

export async function createContentItem(store, input, actor) {
  const now = new Date();
  const doc = {
    kind: input.kind,
    text: input.text,
    imageUrl: input.imageUrl,
    imagePath: input.imagePath,
    status: input.status,
    createdBy: actor.uid || null,
    createdByEmail: actor.email || null,
    createdAt: now,
    updatedAt: now,
    publishedAt: input.status === "published" ? now : null,
  };
  const id = `c_${crypto.randomUUID()}`;
  await store.createDocument(CONTENT_COLLECTION, id, doc);
  return { id, ...doc };
}

export async function updateContentItem(store, id, patch) {
  if (!ID_RE.test(String(id || ""))) throw new ContentError(400, "A valid content id is required.");
  const existing = await store.getDocument(CONTENT_COLLECTION, id);
  if (!existing) throw new ContentError(404, "Content not found.");
  const next = { ...patch };
  if (next.status === "published" && existing.status !== "published") {
    next.publishedAt = new Date();
  } else if (next.status !== "published") {
    next.publishedAt = existing.publishedAt || null;
  }
  await store.updateDocument(CONTENT_COLLECTION, id, next, { updateTime: existing.updateTime });
  return { id, ...existing, ...next };
}

/**
 * Delete a question/update for good — no archive, no history, nothing kept.
 *
 * Firestore does NOT cascade: deleting `contentItems/{id}` leaves its
 * `responses` subcollection orphaned, and each answered question also wrote a
 * mirrored Monthly-Request credit at `users/{uid}/feedback/question_{id}`.
 * All three are removed here, or a deleted question would keep counting as a
 * fulfilled request and keep the credit after the question it earned is gone.
 * The credit docs are NOT history of the deletion — they are the response
 * itself, so they go with it and the month's count drops accordingly.
 *
 * Child deletes are best-effort per document (one failing must not stop the
 * sweep), but the content document itself is deleted last and a failure there
 * propagates: while it exists the item is still visible, so the caller must
 * hear that the delete did not happen.
 */
export async function deleteContentItem(store, id) {
  if (!ID_RE.test(String(id || ""))) throw new ContentError(400, "A valid content id is required.");
  const existing = await store.getDocument(CONTENT_COLLECTION, id);
  if (!existing) throw new ContentError(404, "Content not found.");

  if (existing.kind === "question") {
    const responsesPath = `${CONTENT_COLLECTION}/${id}/${RESPONSES_SUBCOLLECTION}`;
    const responses = await store.listCollection(responsesPath).catch(() => []);
    const childDeletes = responses.map(async (response) => {
      if (response && response.userId) {
        await store
          .deleteDocument("users", `${response.userId}/feedback/question_${id}`)
          .catch(() => null);
      }
      await store.deleteDocument(responsesPath, response.id).catch(() => null);
    });
    await Promise.allSettled(childDeletes);
  }

  await store.deleteDocument(CONTENT_COLLECTION, id);
  return { id, deleted: true };
}

async function listQuestionResponders(store, questionId) {
  const responses = await store.listCollection(
    `${CONTENT_COLLECTION}/${questionId}/${RESPONSES_SUBCOLLECTION}`,
  );
  return responses.map((response) => ({
    userId: response.userId,
    testerId: response.testerId || null,
    email: response.email || null,
    text: response.text || "",
    createdAt: response.createdAt || null,
    period: response.period || null,
  }));
}

export async function getAdminContentOverview(store) {
  const items = await listContentItems(store);
  const questions = [];
  for (const item of items) {
    if (item.kind !== "question") continue;
    questions.push({ ...item, responses: await listQuestionResponders(store, item.id) });
  }
  return { items, questions };
}

export async function getTesterContentFeed(store, tester) {
  const items = await listContentItems(store, { publishedOnly: true });
  const annotated = [];
  for (const item of items) {
    if (item.kind !== "question") {
      annotated.push({ ...item, answered: false, myResponse: null });
      continue;
    }
    const response = await store.getDocument(
      `${CONTENT_COLLECTION}/${item.id}/${RESPONSES_SUBCOLLECTION}`,
      tester.userId,
    );
    annotated.push({
      ...item,
      answered: Boolean(response),
      myResponse: response
        ? {
            text: response.text || "",
            createdAt: response.createdAt || null,
            period: response.period || null,
          }
        : null,
    });
  }
  return annotated;
}

export function buildQuestionResponseFeedback({
  question,
  tester,
  email,
  responseText,
  period = currentPeriod(),
}) {
  return {
    testerId: tester.id,
    email: String(email).trim().toLowerCase(),
    title: `Question response: ${String(question.text || "Question").slice(0, 80)}`,
    body: responseText,
    area: "other",
    status: "submitted",
    period,
    contentId: question.id,
    contentKind: "question",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

export async function submitQuestionResponse(store, { questionId, tester, email, text }) {
  if (!ID_RE.test(String(questionId || ""))) {
    throw new ContentError(400, "A valid question id is required.");
  }
  const question = await store.getDocument(CONTENT_COLLECTION, questionId);
  if (!question || question.kind !== "question" || question.status !== "published") {
    throw new ContentError(404, "Question not found.");
  }

  const period = currentPeriod();
  const now = new Date();
  const responseDoc = {
    userId: tester.userId,
    testerId: tester.id,
    email: String(email).trim().toLowerCase(),
    text,
    period,
    createdAt: now,
    updatedAt: now,
  };
  const feedbackDoc = buildQuestionResponseFeedback({
    question,
    tester,
    email,
    responseText: text,
    period,
  });

  await store.createQuestionResponseWithCredit({
    questionId,
    userId: tester.userId,
    responseDoc,
    feedbackDoc,
  });

  return { questionId, period, feedbackId: `question_${questionId}` };
}
