import test from "node:test";
import assert from "node:assert/strict";
import {
  rowCheck,
  repairFocus,
  compareCases,
  type TestReport,
} from "../src/fixture";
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
  assert.equal(localRunner("a".repeat(64), "../runner"), undefined);
});

test("CSV reliability · guidance uses only known failed cases and never echoes arbitrary text", () => {
  const cases = [
    { name: "Commas", passed: true },
    { name: "Line breaks", passed: false },
    { name: "<|im_end|>", passed: false },
  ];
  const focus = repairFocus({ status: "Failed", cases });
  assert.match(focus, /Line breaks — Quote fields containing CR or LF/);
  assert.doesNotMatch(focus, /im_end|Commas/);
  for (const status of [
    "Passed",
    "Timeout",
    "Discarded",
    "Cancelled",
    "Running",
  ] as const)
    assert.equal(repairFocus({ status, cases }), "");
});
test("CSV reliability · compare matched reports and distinguish new, resolved and persistent failures", () => {
  const previous: TestReport = {
    id: 1,
    by: "Tester",
    created: 1,
    finished: 2,
    status: "Failed",
    fixture: "csv-v1",
    digest: "a",
    harness: "csv-checks-v1",
    image: "vm",
    revision: 1,
    canCancel: false,
    cases: grade(["Name,City", "", "", ""]),
  };
  const current: TestReport = {
    ...previous,
    id: 2,
    digest: "b",
    cases: previous
      .cases!.map((c) => ({ ...c, passed: c.name === "Line breaks" }))
      .reverse(),
  };
  assert.deepEqual(compareCases(previous, current), {
    fixed: ["Line breaks"],
    regressed: ["Empty export"],
    remaining: ["Doubled quotes", "Commas"],
  });
  for (const change of [
    { image: "other" },
    { harness: "other" },
    { fixture: "other" },
    { cases: undefined },
    { status: "Invalid output" as const },
  ])
    assert.equal(compareCases(previous, { ...current, ...change }), undefined);
});

test("CSV reliability · detect header hazards without treating string literals or field maps as row maps", () => {
  const invalid = { status: "Invalid output" as const };
  assert.match(
    rowCheck(invalid, "[headers.map(record), ...rows.map(record)]")!,
    /individual strings/,
  );
  assert.match(rowCheck(invalid, "[...headers, ...rows]")!, /flattens/);
  assert.match(rowCheck(invalid, "headers.join(',')")!, /bypasses/);
  assert.equal(
    rowCheck(invalid, "[headers.map(field), ...rows.map(record)]"),
    undefined,
  );
  assert.equal(
    rowCheck(invalid, "const example = 'headers.join()';"),
    undefined,
  );
  assert.equal(
    rowCheck(invalid, "headers = headers.map(encode); headers.join(',')"),
    undefined,
  );
  const example = 'const test = /"/g; const example = "headers.join()";';
  assert.equal(rowCheck(invalid, example), undefined);
  assert.match(rowCheck(invalid, example + "headers.join(',')")!, /bypasses/);
  assert.equal(rowCheck({ status: "Passed" }, "headers.join(',')"), undefined);
  assert.equal(rowCheck(undefined, "headers.join(',')"), undefined);
  const focus = rowCheck(
    {
      status: "Failed",
      cases: [
        { name: "Doubled quotes", passed: false },
        { name: "Line breaks", passed: true },
      ],
    },
    "headers.join(',')",
  );
  assert.match(focus!, /doubling the header quote/);
  assert.doesNotMatch(focus!, /line breaks|CR or LF/);
});
