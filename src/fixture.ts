export const harness = "csv-checks-v1";
export type Verdict =
  | "Running"
  | "Stopping"
  | "Passed"
  | "Failed"
  | "Cancelled"
  | "Interrupted"
  | "Timeout"
  | "Resource limit"
  | "Invalid output"
  | "Isolation unavailable"
  | "Cleanup unconfirmed"
  | "Discarded";
export type TestReport = {
  canCancel: boolean;
  id: number;
  revision: number;
  fixture: string;
  harness: string;
  digest: string;
  image: string;
  by: string;
  created: number;
  finished: number | null;
  status: Verdict;
  cases?: { name: string; passed: boolean }[];
};
export type TestConfig = { enabled: boolean; image?: string; reason?: string };
export type TestPreview = {
  ticket: string;
  body: string;
  digest: string;
  image: string;
  names: string[];
};
export function testLabel(reports?: TestReport[]) {
  const current = reports?.[0];
  if (!current) return "Untested";
  return current.status === "Passed" || current.status === "Failed"
    ? "Tests " + current.status.toLowerCase()
    : current.status;
}

// Only fixed exercise rules may enter the system prompt. Never interpolate
// guest output, task text, model advice or even a caller-supplied case name.
const checks = [
  [
    "Empty export",
    "Keep the header as one record even without data. No final CRLF.",
  ],
  [
    "Commas",
    "Quote individual fields containing commas. Preserve empty fields.",
  ],
  [
    "Line breaks",
    "Quote fields containing CR or LF. Preserve the original characters inside them. Use CRLF only between records.",
  ],
  [
    "Doubled quotes",
    "Trace a quote inside a header as well as a data field. Apply the same field encoder to both. Double each embedded quote before wrapping the field in quotes.",
  ],
] as const;

export function repairFocus(report?: Pick<TestReport, "status" | "cases">) {
  if (report?.status === "Invalid output")
    return "No graded cases. Trace the return type and row construction first. A row formatter takes an array. Passing it each header string or spreading headers can break row.map.";
  if (report?.status !== "Failed") return "";
  const failed = checks.filter(([name]) =>
    report.cases?.some((c) => c.name === name && c.passed === false),
  );
  return failed.map(([name, hint]) => name + " — " + hint).join(" ");
}

export function compareCases(previous: TestReport, current: TestReport) {
  if (
    !previous.cases ||
    !current.cases ||
    previous.image !== current.image ||
    previous.harness !== current.harness ||
    previous.fixture !== current.fixture ||
    ![previous, current].every(
      (t) => t.status === "Passed" || t.status === "Failed",
    )
  )
    return;
  const before = new Map(previous.cases.map((c) => [c.name, c.passed]));
  const fixed: string[] = [],
    regressed: string[] = [],
    remaining: string[] = [];
  for (const { name, passed } of current.cases) {
    if (!before.has(name)) return;
    if (!passed) (before.get(name) ? regressed : remaining).push(name);
    else if (!before.get(name)) fixed.push(name);
  }
  return { fixed, regressed, remaining };
}

// A possible cause to inspect, never a verdict. Reuse only fixed text. Mask
// both strings and CSV regex literals. A quote in a regex cannot open a string.
export function rowCheck(
  report: Pick<TestReport, "status" | "cases"> | undefined,
  body: string,
) {
  if (!report || !repairFocus(report)) return;
  const code = body.replace(
    /\/[^/\r\n]+\/[gimu]*|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/g,
    "''",
  );
  const formatter = /\brows\s*\.\s*map\s*\(\s*([a-zA-Z_$][\w$]*)\s*\)/.exec(
    code,
  )?.[1];
  const mapped = /\bheaders\s*\.\s*map\s*\(\s*([a-zA-Z_$][\w$]*)\s*\)/.exec(
    code,
  )?.[1];
  const raw =
    /\bheaders\s*\.\s*join\s*\(/.test(code) &&
    !/\bheaders\s*=(?!=|>)/.test(code);
  const spread = /\[\s*\.\.\.\s*headers\s*,/.test(code);
  if (!raw && !spread && !(mapped && mapped === formatter)) return;
  const issue = raw
    ? "Check whether headers.join bypasses field escaping."
    : spread
      ? "Spreading headers flattens the first row."
      : "headers.map calls the row formatter on individual strings.";
  const checks = [
    issue,
    "Check the result construction. Use [headers, ...rows].map(formatRow) with the existing row formatter in place of formatRow. It must receive the header array once.",
  ];
  if (
    report.status === "Invalid output" ||
    report.cases?.some((c) => c.name === "Line breaks" && !c.passed)
  ) {
    checks.push(
      "Remove replacements of CR or LF with backslash sequences. Preserve literal line breaks inside quoted fields.",
    );
  }
  if (
    raw &&
    report.cases?.some((c) => c.name === "Doubled quotes" && !c.passed)
  ) {
    checks.push(
      "Trace a header containing an embedded quote through headers.join and through the row formatter. Which expression skips doubling the header quote? Focus on that header expression.",
    );
  }
  if (mapped && mapped === formatter) {
    checks.push(
      "Trace a single header string passed to the row formatter. A string has no map method. Apply the formatter to the entire headers array once. Never substitute headers.join, which skips field encoding.",
    );
  }
  return checks.join(" ");
}
