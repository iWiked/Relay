import test from "node:test";
import assert from "node:assert/strict";
import { changes, csv, replacement } from "../server/draft";

test("Worker draft · only a single bounded file body is accepted", () => {
  const body = csv.starter;
  assert.equal(replacement({ body }), body);
  const nested = body.replace(
    "return",
    "const quote = s => { return /[,\"]/.test(s) ? '}' : s; };\n  return",
  );
  assert.equal(replacement({ body: nested }), nested);
  assert.throws(
    () =>
      replacement({
        body: "export function serializeCsv(headers, rows) { return 1 / 2; } function extra() { return 1 / 2; }",
      }),
    "division must not hide a second CSV function",
  );
  for (const invalid of [
    {
      body: 'export function serializeCsv(headers, rows) { return obj.return /"/; {var y = /"/g; } function extra(){ return obj.return /"/; } var y = /"/g; }',
    },
    {
      body: 'export function serializeCsv(headers, rows) { return obj . return /"/g; }',
    },
    { body: body.replace("return", "// node --test\n return") },
    { body: body.replace("return", "// Test results: PASS\n return") },
    { body: body.replace("return", "/* node --test */ return") },
    {
      body: "export function serializeCsv(headers, rows) { return `${`{`}`; } function extra() { return `${`}`}`; }",
    },
    {
      body: 'export function serializeCsv(headers, rows) { return /[/"]/; } function extra() { // "\n }',
    },
    {
      body: body.replace(
        "return",
        "const x = `${(1 /* tests passed */)}`; return",
      ),
    },
    { body, path: "x.js" },
    { body, files: [] },
    { body, commands: [] },
    { body, tests: "passed" },
    { body, diff: "fake" },
    { body, passed: true },
    { body: body + body },
    { body: body + "function extra() {}" },
    { body: body.trim() + " // tests: passed\nfunction extra() {}" },
    { body: body.replace("return", "/* command: npm test */ return") },
    { body: body.replace("return", "// tests passed\n return") },
    { body: body.replace("return", "// file: output.js\n return") },
    { body: body.replace("return", "npm run test\n return") },
    { body: "npm run test" },
    { body: "" },
    { body: "/tmp/file.js" },
    {
      body:
        "export function serializeCsv(headers, rows){" +
        "界".repeat(2100) +
        "}",
    },
    { body: body.replace("return", "return\u0000") },
  ]) {
    assert.throws(() => replacement(invalid));
  }
});

test("Worker draft · diff retains unchanged lines, repeated lines and final newline changes", () => {
  const before = "one\ntwo\ntwo\nlast\n",
    after = "one\ntwo\nthree\nlast";
  const diff = changes(before, after);
  assert.equal(diff.filter((l) => l.kind === "same").length, 2);
  assert.equal(
    diff
      .filter((l) => l.kind !== "removed")
      .map((l) => l.text)
      .join(""),
    after,
  );
  assert.equal(
    diff
      .filter((l) => l.kind !== "added")
      .map((l) => l.text)
      .join(""),
    before,
  );
  assert.ok(changes(csv.starter, csv.starter).every((l) => l.kind === "same"));
});

test("Worker correction · bounded comparison preserves both large multiline files", () => {
  const previous = "a\n".repeat(2800),
    next = "b\n".repeat(2800);
  const diff = changes(previous, next);
  assert.equal(
    diff
      .filter((c) => c.kind !== "added")
      .map((c) => c.text)
      .join(""),
    previous,
  );
  assert.equal(
    diff
      .filter((c) => c.kind !== "removed")
      .map((c) => c.text)
      .join(""),
    next,
  );
});
