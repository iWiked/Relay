import { JobQueue } from "./agent-jobs";
import { FeedbackLoop, type Control } from "./agent-loop";
import type { NextStep, LoopTeam } from "./loop";
import { ReviewRequest, ReviewResults } from "./agent-code-review";
import { FixtureActions } from "./agent-fixture";
import { testLabel } from "./fixture";
import { ExercisePreview, DraftResult } from "./agent-draft";
import { useEffect, useRef, useState } from "react";
import { ExcerptPicker, TransferCard } from "./agent-handoff";
import type { Excerpt } from "./work";
import { BriefResult, WorkerNotes, AttemptHistory } from "./agent-brief";
import type { NoteRef } from "./memory";
import type { BriefInput, BriefPreview, BriefAttempt } from "./work";
import { ClipboardList, RefreshCw } from "lucide-react";
import { Modal, usePageVisible } from "./ui";
import { message, request } from "./session";
import type {
  Checklist,
  ChecklistPreview,
  WorkerActivity,
  WorkerPolicy,
  WorkerRecord,
} from "./work";

export function WorkerSettings({
  policy,
  save,
  busy,
  close,
  error,
}: {
  policy: WorkerPolicy;
  save: (
    enabled: boolean,
    briefs: boolean,
    drafts: boolean,
    tests?: boolean,
  ) => void;
  busy: boolean;
  close: () => void;
  error: string;
}) {
  return (
    <Modal
      title="Checklist workers"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="stack agentForm">
        <p>
          Checklists use offline rules. Enable Ollama briefs separately to let a
          person send previewed context to a local model. Neither option moves
          tasks.
        </p>
        <p>
          {policy.enabled
            ? "Turning this off makes pending results historical. Agent grants stay saved and will apply again if you re-enable workers."
            : "After enabling workers, use Edit agent to grant Checklist to a level 2 agent."}
        </p>
        {policy.enabled && (
          <>
            <p>
              Briefs also require an installed model in AI settings and a
              separate agent grant. Changing worker policy makes pending results
              historical.
            </p>
            <button
              className="outline"
              disabled={busy}
              onClick={() => save(true, !policy.briefs, !!policy.drafts)}
            >
              {policy.briefs ? "Disable Ollama briefs" : "Enable Ollama briefs"}
            </button>
            <p>
              Code drafts use local Ollama to propose a replacement for the
              bundled CSV exercise. They never write files or run code.
            </p>
            <button
              className="outline"
              disabled={busy}
              onClick={() => save(true, !!policy.briefs, !policy.drafts)}
            >
              {policy.drafts ? "Disable code drafts" : "Enable code drafts"}
            </button>
            {policy.drafts && (
              <>
                <p>
                  Managers can preview and confirm a test of a pending file in a
                  disposable offline VM. Changing this policy makes earlier
                  drafts historical.
                </p>
                {policy.runner?.reason && <small>{policy.runner.reason}</small>}
                <button
                  className="outline"
                  disabled={busy || (!policy.tests && !!policy.runner?.reason)}
                  onClick={() =>
                    save(true, !!policy.briefs, true, !policy.tests)
                  }
                >
                  {policy.tests
                    ? "Disable fixture tests"
                    : "Enable fixture tests"}
                </button>
              </>
            )}
          </>
        )}
        {error && <div role="alert">{error}</div>}
        <div className="agentRow">
          <button className="outline" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => save(!policy.enabled, false, false)}
          >
            {policy.enabled ? "Disable workers" : "Enable workers"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Checks({ item }: { item: Checklist }) {
  return (
    <div className="workerResult">
      <strong>
        {item.route.join(" → ")} · v{item.version}
      </strong>
      <small>
        Local rules · {item.checks.length}{" "}
        {item.checks.length === 1 ? "check" : "checks"} · Unverified
      </small>
      <ol>
        {item.checks.map((check) => (
          <li key={check.text}>
            {check.text}
            <small>{check.sources.join(" · ")}</small>
          </li>
        ))}
      </ol>
    </div>
  );
}

function RecordDetails({
  item,
  follow,
}: {
  item: WorkerRecord;
  follow: (id: number) => void;
}) {
  const decision = item.decision;
  return (
    <>
      {(item.handoff || item.outgoing) && (
        <TransferCard
          transfer={(item.handoff ?? item.outgoing)!}
          follow={follow}
        />
      )}
      {item.draft ? (
        <DraftResult item={item} follow={follow} />
      ) : item.brief ? (
        <BriefResult item={item} />
      ) : (
        <Checks item={item} />
      )}
      {item.notes?.length && (
        <small>
          Selected notes · {item.notes.map((n) => "#" + n.id).join(", ")}
        </small>
      )}
      <details>
        <summary>Input revisions</summary>
        <p>
          {item.inputs.agents.map((a) => a.name + " v" + a.version).join(" → ")}
        </p>
        <p>
          Task #{item.inputs.task.id} v{item.inputs.task.revision}
          {item.inputs.parent &&
            " · Parent #" +
              item.inputs.parent.id +
              " v" +
              item.inputs.parent.revision}
          {item.inputs.dependencies
            .map((d) => " · Prerequisite #" + d.id + " v" + d.revision)
            .join("")}
        </p>
        <p>
          Project v{item.inputs.project} · Workers v{item.inputs.policy} ·
          Workspace limit v{item.inputs.workspaceLimit} · Project limit v
          {item.inputs.projectLimit}
        </p>
      </details>
      <small>
        #{item.id} · {item.title} · Requested by {item.by} ·{" "}
        {new Date(item.created).toLocaleString()}
      </small>
      {decision && (
        <p>
          {decision.accepted ? "Accepted" : "Rejected"} by {decision.by} ·{" "}
          {new Date(decision.at).toLocaleString()}
          {decision.reason && " · " + decision.reason}
        </p>
      )}
      {item.stale && <p>Historical · {item.stale}</p>}
    </>
  );
}

type Props = {
  projectId: number;
  taskId: number;
  space: number;
  trace?: (id: number) => void;
  close: () => void;
};
export function WorkerButton({
  projectId,
  taskId,
  space,
  assign,
  busy,
  dirty,
  open,
}: Pick<Props, "projectId" | "taskId" | "space"> & {
  assign: boolean;
  busy: boolean;
  dirty: boolean;
  open: () => void;
}) {
  const [approved, setApproved] = useState(false);
  const [error, report] = useState("");
  useEffect(() => {
    let active = true;
    request<{ approved: boolean }>(
      "projects/" + projectId + "/agents/work/source?taskId=" + taskId,
      undefined,
      space,
    )
      .then((d) => {
        if (active) setApproved(d.approved);
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    return () => {
      active = false;
    };
  }, [taskId, space, projectId]);
  if (error) return <small role="alert">Worker activity · {error}</small>;
  if (!approved) return null;
  return (
    <>
      <button
        type="button"
        className="outline"
        disabled={busy || dirty}
        onClick={open}
      >
        {assign ? "Assign worker" : "Worker activity"}
      </button>
      {dirty && <small>Save changes before opening worker activity.</small>}
    </>
  );
}
export function WorkerDialog({
  projectId,
  taskId,
  space,
  close,
  trace,
}: Props) {
  const path = "projects/" + projectId + "/agents/work";
  const [trigger] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      // React removes the dialog before the native close handler can restore focus.
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    },
    [trigger],
  );
  const [data, setData] = useState<WorkerActivity>();
  const [queueOpen, openQueue] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const visible = usePageVisible() && !inspecting;
  const [refresh, reload] = useState(0);
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [selected, select] = useState("");
  type Mode = "checklist" | "brief" | "draft";
  const [deliverable, mode] = useState<Mode>("checklist");
  const drafting = deliverable === "draft";
  const localMode = deliverable !== "checklist";

  const [picked, pick] = useState<NoteRef[]>([]);
  const [retry, setRetry] = useState<BriefAttempt>();
  const [sourceId, setSource] = useState<number>();
  const [excerpt, choose] = useState<Excerpt>();
  const source = data?.history.find((h) => h.id === sourceId);
  const available =
    data?.history.filter(
      (h) =>
        h.decision?.accepted &&
        !h.draft &&
        !h.stale &&
        !h.handoff &&
        !h.outgoing,
    ) ?? [];
  const body = useRef<HTMLDivElement>(null);
  function follow(id: number) {
    const target = body.current?.querySelector<HTMLElement>(
      '[data-result="' + id + '"]',
    );
    if (target instanceof HTMLDetailsElement) target.open = true;
    target?.focus();
    target?.scrollIntoView({ block: "nearest" });
  }
  function clearSource() {
    setSource(undefined);
    choose(undefined);
  }
  const [sending, send] = useState("");
  const [returnTo, setReturnTo] = useState<BriefInput>();
  const submission = useRef<string | null>(null);
  const [criterion, edit] = useState("");
  const [guidance, setGuidance] = useState("");
  const [include, toggle] = useState(true);
  const [preview, show] = useState<{
    input: BriefInput;
    value: ChecklistPreview | BriefPreview;
  }>();
  const modelLabel = preview?.input.reviewTarget
    ? "draft review"
    : preview?.input.correction
      ? "correction"
      : drafting
        ? "code draft"
        : "brief";
  const [reason, explain] = useState("");
  const [status, announce] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const pending = data?.history.find((h) => !h.stale && !h.decision);
  const [testing, setTesting] = useState(false);
  const activeTest = data?.history.find((h) =>
    h.tests?.some((t) => t.status === "Running" || t.status === "Stopping"),
  );
  const testingNow = testing || !!activeTest;
  const running = data?.attempts.find((a) => a.status === "Running");
  const workers =
    data?.workers.map((a) => ({
      ...a,
      reason:
        source?.agentId === a.id
          ? "Choose a different worker"
          : drafting
            ? a.draftReason
            : localMode
              ? a.briefReason
              : a.reason,
    })) ?? [];
  const worker =
    workers.find((a) => a.id === selected && !a.reason) ??
    (retry ? undefined : workers.find((a) => !a.reason));
  const activeLabel = running
    ? running.review
      ? "draft review"
      : running.fixtureVersion
        ? "code draft"
        : "brief"
    : sending || modelLabel;
  const label = pending?.draft
    ? "code draft"
    : pending?.brief
      ? "brief"
      : "checklist";
  const prior = data?.history.filter((h) => h !== pending) ?? [];
  useEffect(() => {
    if (!visible) return;
    let active = true;
    request<WorkerActivity>(path + "?taskId=" + taskId, undefined, space)
      .then((d) => {
        if (!active) return;
        const cancelled =
          submission.current &&
          d.attempts.find(
            (a) =>
              a.requestId === submission.current && a.status === "Cancelled",
          );
        if (cancelled) {
          submission.current = null;
          clearSource();
          send("");
          pick([]);
          setRetry(undefined);
          announce(
            (cancelled.review
              ? "Draft review"
              : cancelled.fixtureVersion
                ? "Code draft"
                : "Brief") +
              " cancelled. The attempt counts and Ollama may still be busy.",
          );
        }
        setData(d);
      })
      .catch((e) => {
        if (active) {
          setData(undefined);
          report(message(e));
        }
      });
    return () => {
      active = false;
    };
  }, [path, taskId, space, refresh, visible]);
  useEffect(() => {
    // Each completed read supplies fresh data and starts the next timer.
    // Starting a read must not invalidate a slower pending response.
    if (!visible || !data || (!running && !sending && !testingNow) || error)
      return;
    const timer = setTimeout(() => reload((n) => n + 1), 1000);
    return () => clearTimeout(timer);
  }, [running, sending, testingNow, data, error, visible]);
  useEffect(() => {
    title.current?.focus();
  }, [preview, !!data, pending?.id, running?.id, error, retry]);
  function changeMode(value: Mode, attempt?: BriefAttempt, from?: number) {
    const link = attempt?.handoffSource
      ? data?.history.find((h) => h.id === attempt.handoffSource)?.outgoing
      : undefined;
    setSource(link?.excerpt.sourceId ?? from);
    choose(link?.excerpt);
    mode(value);
    setRetry(attempt);
    select(attempt?.agentId ?? "");
    pick([]);
    edit("");
    report("");
    announce("");
    toggle(value === "checklist" && !from);
  }
  useEffect(() => {
    if (
      data &&
      ((deliverable === "brief" && !data.briefs) || (drafting && !data.fixture))
    )
      changeMode("checklist");
  }, [deliverable, drafting, data]);
  function reset() {
    setReturnTo(undefined);
    setGuidance("");
    clearSource();
    report("");
    show(undefined);
    setData(undefined);
    explain("");
    pick([]);
    setRetry(undefined);
    reload((n) => n + 1);
  }
  async function cancel(id: number) {
    wait(true);
    try {
      await request(path, { op: "cancel", id, taskId }, space);
      submission.current = null;
      send("");
      reset();
      announce(
        (running?.review
          ? "Draft review"
          : running?.fixtureVersion
            ? "Code draft"
            : "Brief") +
          " cancelled. The attempt counts and Ollama may still be busy.",
      );
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  async function submit(
    action: "preview" | "confirm" | "accept" | "reject",
    draftRequest?:
      { reviewer: string; question: string } | { reviewId?: number },
  ) {
    if (!data || busy) return;
    const sendingBrief =
      action === "confirm" && preview && "content" in preview.value;
    wait(true);
    report("");
    announce("");
    try {
      if (action === "preview" && draftRequest && "reviewer" in draftRequest) {
        const worker = data.workers.find((a) => a.id === draftRequest.reviewer);
        if (!worker || !pending?.draft)
          throw Error("Refresh worker activity and try again.");
        const input: BriefInput = {
          reviewTarget: {
            sourceId: pending.id,
            revision: pending.revision,
            testId: pending.tests?.[0]?.id ?? null,
          },
          agentId: worker.id,
          version: worker.version,
          taskId,
          revision: data.revision,
          includeDescription: false,
          criterion: draftRequest.question,
          requestId: crypto.randomUUID(),
        };
        const value = await request<BriefPreview>(
          path,
          { ...input, op: "previewReview" },
          space,
        );
        show({ input, value });
      } else if (
        action === "preview" &&
        draftRequest &&
        !("reviewer" in draftRequest) &&
        pending?.draft &&
        pending.tests?.[0]
      ) {
        const input: BriefInput = {
          correction: {
            sourceId: pending.id,
            revision: pending.revision,
            testId: pending.tests[0].id,
            reviewId: draftRequest.reviewId,
          },
          fixtureVersion: pending.draft.fixture.version,
          agentId: pending.agentId,
          version: pending.version,
          taskId,
          revision: data.revision,
          criterion: guidance,
          includeDescription: false,
          requestId: crypto.randomUUID(),
        };
        const value = await request<BriefPreview>(
          path,
          { ...input, op: "previewDraft" },
          space,
        );
        changeMode("draft");
        show({ input, value });
      } else if (action === "preview" && !draftRequest && worker) {
        if (sourceId && !excerpt)
          throw Error("Select an excerpt before previewing.");
        const input: BriefInput = {
          handoff: excerpt,
          fixtureVersion: drafting ? data.fixture?.version : undefined,
          notes: picked.length ? picked : undefined,
          retryOf: retry?.id,
          taskId,
          revision: data.revision,
          agentId: worker.id,
          version: worker.version,
          includeDescription: include,
          criterion,
          requestId: crypto.randomUUID(),
        };
        const value = await request<ChecklistPreview | BriefPreview>(
          path,
          {
            op: drafting
              ? "previewDraft"
              : localMode
                ? "previewBrief"
                : "preview",
            ...input,
          },
          space,
        );
        show({ input, value });
      } else if (action === "confirm" && preview) {
        const local = "content" in preview.value;
        if (local) {
          submission.current = preview.input.requestId;
          send(modelLabel);
          wait(false);
          show(undefined);
        }
        try {
          const response = await request<{ status?: string }>(
            path,
            {
              ...preview.input,
              op: preview.input.reviewTarget
                ? "confirmReview"
                : preview.input.fixtureVersion
                  ? "confirmDraft"
                  : local
                    ? "confirmBrief"
                    : "confirm",
              ticket: preview.value.ticket,
            },
            space,
          );
          if (local && submission.current !== preview.input.requestId) return;
          edit("");
          announce(
            local
              ? response.status === "Completed"
                ? preview.input.reviewTarget
                  ? "Draft review ready. No changes were applied."
                  : preview.input.correction
                    ? "Correction ready. Review the changes and confirm a new fixture test."
                    : (drafting ? "Code draft" : "Brief") +
                      " ready for a decision."
                : (preview.input.reviewTarget
                    ? "Draft review"
                    : drafting
                      ? "Code draft"
                      : "Brief") +
                  " · " +
                  response.status
              : "Checklist ready for a decision.",
          );
          reset();
        } catch (e) {
          if (local && submission.current !== preview.input.requestId) return;
          if (local) reset();
          throw e;
        } finally {
          if (local && submission.current === preview.input.requestId) {
            submission.current = null;
            send("");
          }
        }
      } else if (pending && (action === "accept" || action === "reject")) {
        const accepted = action === "accept";
        await request(
          path,
          {
            op: "decide",
            taskId,
            id: pending.id,
            revision: pending.revision,
            accepted,
            reason: accepted ? "" : reason,
          },
          space,
        );
        announce(
          (pending.draft
            ? "Code draft"
            : pending.brief
              ? "Brief"
              : "Checklist") +
            (accepted ? " accepted." : " rejected.") +
            " The task is unchanged.",
        );
        reset();
      } else throw new Error("Refresh worker activity and try again.");
    } catch (e) {
      report(message(e));
    } finally {
      if (!sendingBrief) wait(false);
    }
  }
  async function waitForDependency(workerId: string, draft: boolean) {
    const agent = data?.workers.find((w) => w.id === workerId);
    if (!agent || !data || busy) return;
    report("");
    wait(true);
    try {
      const input = {
        op: draft ? "previewDraft" : "previewBrief",
        taskId,
        revision: data.revision,
        agentId: agent.id,
        version: agent.version,
        includeDescription: false,
        criterion: "",
        fixtureVersion: draft ? data.fixture?.version : undefined,
        requestId: crypto.randomUUID(),
      };
      const result = await request<{ id: number }>(
        path + "/jobs",
        { op: "enqueue", input },
        space,
      );
      openQueue(true);
      announce(
        "Queued job #" +
          result.id +
          ". Prepare a preview after prerequisites are complete.",
      );
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  function testQueued(id: number) {
    openQueue(true);
    announce("Queued job #" + id + ". No VM started.");
  }
  async function enqueue() {
    if (!preview || busy) return;
    const input = preview.input;
    const op = input.reviewTarget
      ? "previewReview"
      : input.fixtureVersion
        ? "previewDraft"
        : "previewBrief";
    wait(true);
    report("");
    try {
      const job = await request<{ id: number }>(
        path + "/jobs",
        { op: "enqueue", input: { ...input, op } },
        space,
      );
      show(undefined);
      openQueue(true);
      announce("Queued job #" + job.id + ". Nothing has run.");
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  async function controlLoop(input: Control) {
    if (!data || busy) return;
    wait(true);
    try {
      const updated = await request<WorkerActivity>(
        path,
        { ...input, taskId, checkpoint: data.loopCheckpoint },
        space,
      );
      // Guide controls must not reset an in-progress manual assignment or decision.
      setData(updated);
      report("");
      announce(
        input.op === "endLoop"
          ? "Guide ended. Worker history is unchanged."
          : "",
      );
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  function advance(step: NextStep, team: LoopTeam) {
    switch (step.kind) {
      case "Check brief":
      case "Decide":
        follow(step.id);
        break;
      case "Test":
        body.current
          ?.querySelector<HTMLElement>('[data-fixture="' + step.id + '"]')
          ?.focus();
        break;
      case "Review":
        void submit("preview", {
          reviewer: team.reviewer,
          question:
            "Use the named case results and CSV rules to identify the defect. Suggest one concrete change and how to verify it.",
        });
        break;
      case "Correct":
        void submit("preview", { reviewId: step.review });
        break;
      case "Research":
      case "Handoff": {
        const draft = step.kind === "Handoff";
        const attempt = data?.attempts.find((a) => a.id === step.retry);
        changeMode(draft ? "draft" : "brief", attempt, step.source);
        select(draft ? team.developer : team.researcher);
        edit(
          draft
            ? "Implement serializeCsv for the supplied exercise. Check quoting, row separators and empty fields."
            : "Identify CSV serialization edge cases and examples to test for commas, quotes, line breaks and empty fields.",
        );
        requestAnimationFrame(() =>
          body.current
            ?.querySelector<HTMLElement>(
              draft && !attempt ? "textarea" : "[data-criterion]",
            )
            ?.focus(),
        );
        break;
      }
    }
  }
  const heading = preview
    ? "content" in preview.value
      ? "Preview " + modelLabel
      : "Preview checklist"
    : running || sending
      ? "Generating " + activeLabel
      : pending
        ? "Review " + label
        : "Worker activity";
  return (
    <Modal
      title={
        data?.briefs || data?.fixture ? "Worker assignment" : "Checklist worker"
      }
      close={() => {
        if (!busy) close();
      }}
    >
      <div ref={body} className="stack agentForm workerBody" aria-busy={busy}>
        <div className="agentRow">
          <h2 tabIndex={-1} ref={title}>
            {heading}
          </h2>
          <button
            type="button"
            className="icon"
            aria-label="Refresh worker activity"
            title="Refresh worker activity"
            disabled={busy}
            onClick={() => {
              announce("");
              reset();
            }}
          >
            <RefreshCw />
          </button>
        </div>
        {error && <div role="alert">{error}</div>}
        {status && (
          <div className="memoryStatus" role="status">
            {status}
          </div>
        )}
        {!data && !error && !status && (
          <p role="status">Loading worker activity…</p>
        )}
        {data && (
          <>
            <div className="workerSource">
              <strong>{data.title}</strong>
              {data.source && (
                <small>
                  {data.source.parentKey} · Approved plan #{data.source.runId} ·
                  Step {data.source.step + 1}
                  {data.source.title !== data.title &&
                    " · " + data.source.title}
                  {trace && !preview && (
                    <button
                      disabled={busy}
                      className="text"
                      onClick={() => trace(data.source!.runId)}
                    >
                      Trace approved plan
                    </button>
                  )}
                </small>
              )}
            </div>
            {!preview && !sending && (
              <div>
                <button
                  className="text"
                  aria-expanded={queueOpen}
                  disabled={busy}
                  onClick={() => openQueue(!queueOpen)}
                >
                  Task queue
                </button>
                {queueOpen && (
                  <JobQueue
                    path={path}
                    space={space}
                    taskId={taskId}
                    onInspect={setInspecting}
                    trace={trace}
                    changed={() => reload((n) => n + 1)}
                  />
                )}
              </div>
            )}
            {!preview && !sending && (
              <FeedbackLoop
                data={data}
                busy={busy || testingNow}
                control={controlLoop}
                advance={advance}
              />
            )}
            {running || sending ? (
              <div>
                <p role="status">
                  {running
                    ? running.model + " · Attempt " + running.attempt + " of 3"
                    : "Submitting " + activeLabel + "…"}
                </p>
                <p>
                  You can close this window and return to Worker activity.
                  Cancellation discards the result and still counts as one
                  attempt.
                </p>
                {running?.canCancel && (
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => cancel(running.id)}
                  >
                    Cancel {activeLabel}
                  </button>
                )}
              </div>
            ) : preview ? (
              <>
                {preview.input.reviewTarget && (
                  <div className="workerSource">
                    <strong>
                      Review draft #{preview.input.reviewTarget.sourceId} ·{" "}
                      {preview.input.reviewTarget.testId
                        ? "Test #" + preview.input.reviewTarget.testId
                        : "Untested"}
                    </strong>
                    <p>
                      The Reviewer receives this file and any listed case
                      results. It cannot run code, change the file or decide the
                      draft.
                    </p>
                  </div>
                )}
                {preview.input.correction && (
                  <div className="workerSource">
                    <strong>
                      Correct draft #{preview.input.correction.sourceId} using
                      test #{preview.input.correction.testId}
                    </strong>
                    {preview.input.correction.reviewId && (
                      <small>
                        Includes the suggestion from review #
                        {preview.input.correction.reviewId}.
                      </small>
                    )}
                    <p>
                      A changed file replaces the pending proposal. The previous
                      draft and report stay in history. Review the new file
                      before confirming a separate VM run.
                    </p>
                  </div>
                )}
                {preview.input.handoff && (
                  <div className="workerSource handoffBox">
                    <strong>
                      Handoff from {source?.agent} · #
                      {preview.input.handoff.sourceId}
                    </strong>
                    <blockquote>{preview.input.handoff.text}</blockquote>
                    <small>
                      Confirming reserves this recipient for the source.
                    </small>
                  </div>
                )}
                {"content" in preview.value ? (
                  <>
                    {preview.value.fixture && (
                      <ExercisePreview fixture={preview.value.fixture} />
                    )}
                    <strong>{preview.value.route.join(" → ")}</strong>
                    <small>
                      {preview.value.model} · Attempt {preview.value.attempt} of
                      3 · {preview.value.remaining} model attempts available
                      today
                    </small>
                    <pre
                      className="briefPrompt"
                      tabIndex={0}
                      aria-label={"Outgoing " + modelLabel + " prompt"}
                    >
                      {preview.value.content}
                    </pre>
                    <p>
                      Confirm within two minutes to send this exact prompt to
                      local Ollama. This uses one project attempt even if it
                      fails. People with agent access can read the result.
                    </p>
                  </>
                ) : (
                  <>
                    <Checks item={preview.value.result} />
                    <details>
                      <summary>Inputs and worker settings</summary>
                      <p>Goal · {preview.value.goal || "None"}</p>
                      <p>Priority · {preview.value.priority}</p>
                      <p>
                        Description ·{" "}
                        {preview.input.includeDescription
                          ? preview.value.description || "Empty"
                          : "Excluded"}
                      </p>
                      <p>Skills · {preview.value.skills.join(", ")}</p>
                      <p>
                        Agent instructions ·{" "}
                        {preview.value.instructions || "None"}
                      </p>
                    </details>
                    <p>
                      Project members with agent access can read this result.
                      Confirm within two minutes. Local rules use the task, your
                      criterion, selected notes and Verify skills. No model or
                      tools run.
                    </p>
                  </>
                )}
                {"content" in preview.value && (
                  <>
                    <small>
                      Queue this step to run later. You will re-enter any free
                      text and confirm a fresh preview.
                    </small>
                    <button
                      className="outline"
                      disabled={busy}
                      onClick={enqueue}
                    >
                      Queue this step
                    </button>
                  </>
                )}
                <div className="agentRow">
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => {
                      setReturnTo(preview.input);
                      show(undefined);
                    }}
                  >
                    Back
                  </button>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => submit("confirm")}
                  >
                    {"content" in preview.value
                      ? "Send " + modelLabel + " to Ollama"
                      : "Confirm assignment"}
                  </button>
                </div>
              </>
            ) : pending ? (
              <>
                <div
                  key={"result-" + pending.id}
                  tabIndex={-1}
                  data-result={pending.id}
                >
                  <RecordDetails item={pending} follow={follow} />
                  <ReviewResults item={pending} attempts={data.attempts} />
                </div>
                {pending.draft && !testingNow && (
                  <ReviewRequest
                    item={pending}
                    data={data}
                    busy={busy}
                    initial={
                      returnTo?.reviewTarget?.sourceId === pending.id
                        ? returnTo
                        : undefined
                    }
                    preview={(id, question) =>
                      submit("preview", { reviewer: id, question })
                    }
                  />
                )}
                {pending.draft && (
                  <FixtureActions
                    key={pending.id}
                    queued={testQueued}
                    correction={{
                      guidance,
                      edit: setGuidance,
                      initialReviewId:
                        returnTo?.correction?.sourceId === pending.id
                          ? returnTo.correction.reviewId
                          : undefined,
                      preview: (reviewId) => submit("preview", { reviewId }),
                    }}
                    blocked={busy}
                    item={pending}
                    data={data}
                    path={path}
                    space={space}
                    refresh={() => reload((n) => n + 1)}
                    waiting={testing}
                    setWaiting={setTesting}
                  />
                )}
                {data.canAssign && !testingNow && (
                  <>
                    <p>
                      Your decision records the result and leaves the task
                      unchanged.
                    </p>
                    <label>
                      Rejection reason (optional)
                      <input
                        maxLength={400}
                        value={reason}
                        onChange={(e) => explain(e.target.value)}
                      />
                    </label>
                    <div className="agentRow">
                      <button
                        className="primary"
                        disabled={busy || !!reason.trim()}
                        onClick={() => submit("accept")}
                      >
                        Accept {label}
                      </button>
                      <button
                        className="outline"
                        disabled={busy}
                        onClick={() => submit("reject")}
                      >
                        Reject {label}
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : data.blocker ? (
              <>
                <p role="status">{data.blocker}</p>
                {data.canAssign && data.canWait && (
                  <div className="stack">
                    {data.workers.map((agent) => (
                      <div className="agentRow" key={agent.id}>
                        {!agent.briefReason && (
                          <button
                            className="outline"
                            disabled={busy}
                            onClick={() => waitForDependency(agent.id, false)}
                          >
                            Queue brief · {agent.name}
                          </button>
                        )}
                        {!agent.draftReason && (
                          <button
                            className="outline"
                            disabled={busy}
                            onClick={() => waitForDependency(agent.id, true)}
                          >
                            Queue draft · {agent.name}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              data.canAssign && (
                <>
                  {!!available.length && !retry && (
                    <label>
                      Hand off accepted work
                      <select
                        disabled={busy}
                        value={sourceId ?? ""}
                        onChange={(e) =>
                          changeMode(
                            deliverable,
                            undefined,
                            Number(e.target.value) || undefined,
                          )
                        }
                      >
                        <option value="">No handoff</option>
                        {available.map((h) => (
                          <option key={h.id} value={h.id}>
                            #{h.id} · {h.agent} ·{" "}
                            {h.brief ? "Brief" : "Checklist"}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {source && (
                    <ExcerptPicker
                      key={source.id}
                      source={source}
                      excerpt={excerpt}
                      choose={choose}
                      locked={!!retry}
                      busy={busy}
                    />
                  )}
                  {(data.briefs || data.fixture) && (
                    <label>
                      Deliverable
                      <select
                        value={deliverable}
                        disabled={busy || !!retry}
                        onChange={(e) => {
                          const value = e.target.value as Mode;
                          mode(value);
                          pick([]);
                          select("");
                          edit("");
                          report("");
                          announce("");
                          toggle(value === "checklist" && !source);
                        }}
                      >
                        <option value="checklist">
                          Checklist · Local rules
                        </option>
                        {data.briefs && (
                          <option value="brief">Research brief · Ollama</option>
                        )}
                        {data.fixture && (
                          <option value="draft">Code draft · Ollama</option>
                        )}
                      </select>
                    </label>
                  )}
                  {drafting && data.fixture && (
                    <ExercisePreview fixture={data.fixture} />
                  )}
                  {retry && (
                    <div>
                      <p>
                        Retry #{retry.id} · Select notes and confirm a new
                        prompt. Attempt {retry.attempt + 1} of 3.
                      </p>
                      <button
                        className="text"
                        onClick={() => changeMode(deliverable)}
                      >
                        Start a separate assignment
                      </button>
                    </div>
                  )}
                  {worker ? (
                    <>
                      <label>
                        {drafting
                          ? "Code draft worker"
                          : localMode
                            ? "Brief worker"
                            : "Checklist worker"}
                        <select
                          value={worker.id}
                          onChange={(e) => {
                            select(e.target.value);
                            pick([]);
                          }}
                          disabled={busy || !!retry}
                        >
                          {workers.map((a) => (
                            <option
                              value={a.id}
                              key={a.id}
                              disabled={!!a.reason}
                            >
                              {a.name}
                              {a.reason ? " · " + a.reason : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {drafting
                          ? "Draft request"
                          : localMode
                            ? "Brief request"
                            : "Additional criterion (optional)"}
                        <input
                          data-criterion=""
                          value={criterion}
                          disabled={busy}
                          maxLength={400}
                          onChange={(e) => edit(e.target.value)}
                          placeholder={
                            drafting
                              ? "For example, preserve headers when there are no rows"
                              : localMode
                                ? "Which CSV fields need quoting?"
                                : "For example, check empty exports"
                          }
                        />
                      </label>
                      <div>
                        <label className="tick">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={include}
                            onChange={(e) => toggle(e.target.checked)}
                          />
                          Include task description
                        </label>
                        <p>
                          {!localMode && "Unchecked items become checks. "}The
                          description may include text from the original plan.
                        </p>
                      </div>
                      <WorkerNotes
                        key={worker.id}
                        path={"projects/" + projectId + "/agents"}
                        space={space}
                        agentId={worker.id}
                        revision={worker.version}
                        picked={picked}
                        select={pick}
                        busy={busy}
                      />
                      <button
                        className="primary"
                        disabled={busy || (!!sourceId && !excerpt)}
                        onClick={() => submit("preview")}
                      >
                        <ClipboardList />{" "}
                        {localMode
                          ? "Preview " + modelLabel
                          : "Preview checklist"}
                      </button>
                    </>
                  ) : (
                    <>
                      <p>
                        Grant{" "}
                        {drafting
                          ? "Code draft"
                          : localMode
                            ? "Ollama brief"
                            : "Checklist"}{" "}
                        to an eligible level 2 agent in Agents → Edit agent.
                        Check the task team and supervisor limits.
                      </p>
                      {workers.map((a) => (
                        <small key={a.id}>
                          {a.name} · {a.reason}
                        </small>
                      ))}
                    </>
                  )}
                </>
              )
            )}
            {activeTest && activeTest !== pending && (
              <FixtureActions
                queued={testQueued}
                item={activeTest}
                data={data}
                path={path}
                space={space}
                refresh={() => reload((n) => n + 1)}
                waiting={testing}
                setWaiting={setTesting}
              />
            )}
            {!data.canAssign && (
              <p>Assignment and decisions require Run agents and Edit tasks.</p>
            )}
            {!preview && (
              <AttemptHistory
                attempts={data.attempts}
                retry={
                  !pending &&
                  !sending &&
                  !busy &&
                  !running &&
                  !data.blocker &&
                  (data.briefs || data.fixture)
                    ? (attempt) =>
                        changeMode(
                          attempt.fixtureVersion ? "draft" : "brief",
                          attempt,
                        )
                    : undefined
                }
              />
            )}
            {!preview && prior.length > 0 && (
              <section
                className="workerHistory"
                aria-label={
                  data.briefs || data.fixture
                    ? "Worker history"
                    : "Checklist history"
                }
              >
                <h3>History</h3>
                {prior.map((item) => (
                  <details key={item.id} data-result={item.id} tabIndex={-1}>
                    <summary>
                      #{item.id} · {item.agent} ·{" "}
                      {item.draft
                        ? "Code draft · " + testLabel(item.tests) + " · "
                        : item.brief
                          ? "Brief · "
                          : ""}
                      {item.decision
                        ? item.decision.accepted
                          ? "Accepted"
                          : "Rejected"
                        : "Historical"}
                    </summary>
                    <RecordDetails item={item} follow={follow} />
                    <ReviewResults item={item} attempts={data.attempts} />
                  </details>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
