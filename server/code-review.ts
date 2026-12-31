import { rowCheck } from "../src/fixture";
import type {
  WorkerActivity,
  WorkerRecord,
  BriefInput,
  Correction,
} from "../src/work";
import { Invalid } from "./identity";
import { verifiedReport } from "./fixture";
import { csv } from "./draft";

function stale(): never {
  throw new Invalid(
    "The draft, review or test changed. Refresh worker activity and preview again.",
    409,
  );
}

export function inspectDraft(
  activity: WorkerActivity,
  item: WorkerRecord | undefined,
  input: BriefInput,
  running?: number,
) {
  const ref = input.reviewTarget;
  const test = item?.tests?.[0];
  if (
    !ref ||
    !item?.draft ||
    item.id !== ref.sourceId ||
    item.revision !== ref.revision ||
    item.agentId === input.agentId ||
    (test?.id ?? null) !== ref.testId ||
    (test &&
      (test.revision !== ref.revision ||
        !activity.testing.enabled ||
        activity.testing.reason))
  )
    stale();
  const attempts = activity.attempts.filter(
    (a) => a.review?.sourceId === item.id && a.id !== running,
  );
  if (attempts.length >= 3)
    throw new Invalid("This draft has used all three review attempts.", 409);
  const body = item.draft.body;
  const report = test && verifiedReport(test, body, activity.testing.image);
  return {
    attempt: attempts.length + 1,
    inspection: {
      signature: "serializeCsv(headers: string[], rows: string[][]): string",
      fixture: csv,
      body,
      report,
      question: input.criterion,
      rowCheck: rowCheck(report, body),
    },
  };
}

// Only the explicitly selected recommendation goes to a correction prompt.
export function suggestion(activity: WorkerActivity, ref: Correction) {
  const review = activity.attempts.find(
    (a) => a.id === ref.reviewId && a.status === "Completed",
  )?.review;
  if (
    !review?.advice ||
    review.stale ||
    review.sourceId !== ref.sourceId ||
    review.revision !== ref.revision ||
    review.testId !== ref.testId
  )
    stale();
  return review.advice.recommendation;
}
