import { describe, it, expect } from "vitest";
import {
  validateContentInput,
  validateContentPatch,
  validateQuestionResponse,
  buildQuestionResponseFeedback,
  CONTENT_COLLECTION,
  RESPONSES_SUBCOLLECTION,
} from "../src/questions-updates.js";
import { currentPeriod } from "../src/tester-portal.js";

describe("Questions & Updates validation", () => {
  it("accepts a published question with an optional image URL", () => {
    const value = validateContentInput({
      kind: "question",
      text: "  What should we improve first? ",
      imageUrl: "https://example.com/a.png",
      status: "published",
    });
    expect(value).toEqual({
      kind: "question",
      text: "What should we improve first?",
      imageUrl: "https://example.com/a.png",
      imagePath: null,
      status: "published",
    });
  });

  it("accepts an update and defaults missing status to published", () => {
    const value = validateContentInput({ kind: "update", text: "New build is live." });
    expect(value.kind).toBe("update");
    expect(value.status).toBe("published");
    expect(value.imageUrl).toBeNull();
  });

  it("rejects unknown kinds, blank text, bad statuses, and non-HTTPS image URLs", () => {
    expect(() => validateContentInput({ kind: "poll", text: "Hi" })).toThrow(/kind/);
    expect(() => validateContentInput({ kind: "question", text: "   " })).toThrow(/text/);
    expect(() => validateContentInput({ kind: "question", text: "Hi", status: "live" })).toThrow(/status/);
    expect(() =>
      validateContentInput({ kind: "question", text: "Hi", imageUrl: "http://example.com/a.png" }),
    ).toThrow(/https/);
    expect(() =>
      validateContentInput({ kind: "question", text: "Hi", imageUrl: "javascript:alert(1)" }),
    ).toThrow(/https/);
  });

  it("requires a valid status when patching, for draft/publish flows", () => {
    expect(validateContentPatch({ status: "draft" }).status).toBe("draft");
    expect(validateContentPatch({ status: "published" }).status).toBe("published");
    // There is no archived state any more: leaving the dashboard is a delete.
    expect(() => validateContentPatch({ status: "archived" })).toThrow(/status/);
    expect(() => validateContentPatch({ status: "deleted" })).toThrow(/status/);
    expect(() => validateContentPatch({})).toThrow(/status/);
    expect(() => validateContentInput({ kind: "question", text: "Hi", status: "archived" })).toThrow(/status/);
  });

  it("validates a tester response and builds exactly one monthly-credit feedback shape", () => {
    const response = validateQuestionResponse({ text: "  Dark mode first. " });
    expect(response.text).toBe("Dark mode first.");

    const feedback = buildQuestionResponseFeedback({
      question: { id: "c_q1", text: "What should we improve first?" },
      tester: { id: "t_1", userId: "uid_1" },
      email: "ALEX@example.com",
      responseText: response.text,
      period: "2026-12",
    });

    expect(feedback).toMatchObject({
      testerId: "t_1",
      email: "alex@example.com",
      body: "Dark mode first.",
      area: "other",
      status: "submitted",
      period: "2026-12",
      contentId: "c_q1",
      contentKind: "question",
    });
    expect(feedback.title).toContain("Question response:");
  });

  it("uses the current submission period by default, not a publish period", () => {
    expect(currentPeriod(new Date("2026-12-15T12:00:00Z"))).toBe("2026-12");
    expect(CONTENT_COLLECTION).toBe("contentItems");
    expect(RESPONSES_SUBCOLLECTION).toBe("responses");
  });
});
