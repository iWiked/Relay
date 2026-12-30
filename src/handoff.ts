import type { Checklist, Excerpt } from "./work";

// Textarea selection offsets count UTF-16 code units and normalize line breaks.
export function evidence(item: Checklist) {
  const brief = item.brief?.text;
  return (
    brief
      ? [brief.findings, brief.openQuestions, brief.nextSteps]
      : item.checks.map((c) => c.text)
  )
    .join("\n")
    .replace(/\r\n?/g, "\n");
}
export function excerptText(
  text: string,
  range: Pick<Excerpt, "start" | "end">,
) {
  const { start, end } = range;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= end ||
    end > text.length
  )
    return;
  const value = text.slice(start, end);
  if (
    !value.trim() ||
    Array.from(value).length > 1000 ||
    /[\uD800-\uDFFF]/u.test(value)
  )
    return;
  return value;
}
