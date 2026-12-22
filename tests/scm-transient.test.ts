import { expect, test } from "bun:test";
import { GitHubError } from "@/backend/review-policy/pull.ts";
import { ChecksUnreadable } from "@/core/scm/check-state.ts";
import { isTransient, TransientError } from "@/core/scm/transient.ts";
import { AppTokenError } from "@/github/app-token.ts";
import { GitHubError as ClientError } from "@/github/client.ts";

// What counts as transient decides whether a review waits or goes to a person (#365), so every kind is listed here.
const answered = (status: number, path = "/pulls/1"): [string, unknown, boolean] => [
  `HTTP ${status} for ${path}`,
  new GitHubError(status, path),
  status === 403 || status === 429 || status >= 500,
];

const table: [string, unknown, boolean][] = [
  ...[301, 400, 401, 403, 404, 409, 422, 428, 429, 430, 499, 500, 502, 503, 504, 599].map((s) => answered(s)),
  // An answer is judged by its status alone, even when its path reads like a timeout.
  answered(404, "/branches/fix-timeout"),
  ["a rate-limited App call", new AppTokenError(429, "mint a token"), true],
  ["a refused App call", new AppTokenError(404, "find its installation"), false],
  ["a TransientError", new TransientError("GitHub failed"), true],
  ["a network error", new TypeError("fetch failed"), true],
  ["a TimeoutError", new DOMException("slow", "TimeoutError"), true],
  ["an AbortError", new DOMException("stopped", "AbortError"), true],
  ["a bare TimeoutError shape", { name: "TimeoutError" }, true],
  ["a bare AbortError shape", { name: "AbortError" }, true],
  ["a message that says timed out", new Error("the request Timed Out"), true],
  ["a message that says timeout", new Error("gateway timeout"), true],
  ["unreadable checks", new ChecksUnreadable(), false],
  ["a failed GraphQL call", new ClientError("GitHub GraphQL returned HTTP 502"), false],
  ["a body that is not JSON", new SyntaxError("unexpected token"), false],
  ["a plain error", new Error("the pull request is not open"), false],
  ["a string", "timeout", false],
  ["a message-only object", { message: "timeout" }, false],
  ["null", null, false],
  ["undefined", undefined, false],
];

test.each(table)("%s", (_name, error, transient) => {
  expect(isTransient(error)).toBe(transient);
});
