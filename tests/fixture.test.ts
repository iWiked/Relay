import test from "node:test";
import assert from "node:assert/strict";
import { grade } from "../server/fixture";
import { localRunner } from "../server/runner";
test("Worker fixture · non-text, oversized and forged reports are rejected", () => {
  for (const output of [
    [],
    {},
    ["ok", 1, "", ""],
    ["\ud800", "", "", ""],
    ["界".repeat(300), "", "", ""],
    ["PASS".repeat(5000), "", "", ""],
    ["界".repeat(768), "界".repeat(768), "界".repeat(768), "界".repeat(768)],
  ]) {
    assert.throws(() => grade(output));
  }
  assert.ok(
    grade(["passed", "passed", "passed", "passed"]).every((t) => !t.passed),
  );
  assert.equal(localRunner(undefined), undefined);
  assert.equal(localRunner("unapproved"), undefined);
});
