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
