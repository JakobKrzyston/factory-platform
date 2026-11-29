import assert from "node:assert/strict";
import { test } from "node:test";

import { outputTail } from "./verify-base";

test("outputTail keeps a short output whole", () => {
  assert.equal(outputTail("boom"), "boom");
});

test("outputTail keeps the last characters of a long output", () => {
  assert.equal(outputTail("abcdefghij", 4), "ghij");
  assert.equal(outputTail("x".repeat(5000)).length, 4000);
});

test("outputTail of nothing is empty", () => {
  assert.equal(outputTail(""), "");
});
