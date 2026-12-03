import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ReviewRecord } from "@web/types.js";

import { getReviewLabel, getRoundNumber, getStatusWords, shortHead } from "./reviewLabels.js";

const review: ReviewRecord = {
  id: "r1",
  headSha: "abcdef1234567890",
  fileScope: "branch",
  repos: [],
  status: "awaiting-review",
  createdAt: "2026-11-07T00:00:00.000Z",
  updatedAt: "2026-11-07T00:00:00.000Z",
  comments: [],
  resolutions: [],
  iterations: [],
};

describe("the folder tab's label", () => {
  test("is the ticket key when the review has one", () => {
    assert.equal(getReviewLabel({ ...review, ticket: "ACME-1" }), "ACME-1");
  });

  test("is the repository and its short head otherwise", () => {
    const one = { ...review, repos: [{ head: "abcdef1234567890", name: "orders-api", root: "/work/orders-api" }] };

    assert.equal(getReviewLabel(one), "orders-api @ abcdef1");
  });

  test("falls back to the review's head when the repository has no commit yet", () => {
    const one = { ...review, headSha: "workspace", repos: [{ name: "orders-api", root: "/work/orders-api" }] };

    assert.equal(getReviewLabel(one), "orders-api @ workspace");
  });

  test("names several repositories, and with none shows the head", () => {
    const two = {
      ...review,
      repos: [
        { name: "orders-api", root: "/a" },
        { name: "billing", root: "/b" },
      ],
    };

    assert.equal(getReviewLabel(two), "orders-api, billing");
    assert.equal(getReviewLabel(review), "abcdef1");
    assert.equal(getReviewLabel({ ...review, headSha: "workspace", ticket: "  " }), "workspace");
  });

  test("shortens only commits", () => {
    assert.equal(shortHead("0123456789abcdef"), "0123456");
    assert.equal(shortHead("ACME-1"), "ACME-1");
  });
});

describe("the round and the status words", () => {
  test("a review that has shown no diff is in round 1, and later rounds count up", () => {
    const iteration = { createdAt: "2026-11-07T00:00:00.000Z", diff: "", diffHash: "h", resolutionIds: [], submittedCommentIds: [] };

    assert.equal(getRoundNumber(review), 1);
    assert.equal(getRoundNumber({ ...review, iterations: [{ ...iteration, id: 1 }] }), 1);
    assert.equal(getRoundNumber({ ...review, iterations: [{ ...iteration, id: 1 }, { ...iteration, id: 2 }] }), 2);
  });

  test("the status is said in words", () => {
    assert.equal(getStatusWords("awaiting-review"), "awaiting review");
    assert.equal(getStatusWords("awaiting-agent"), "awaiting agent");
    assert.equal(getStatusWords("approved"), "approved");
  });
});
