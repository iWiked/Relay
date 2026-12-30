import { useEffect, useRef, useState } from "react";
import { ClipboardList, RefreshCw } from "lucide-react";
import { Modal } from "./ui";
import { message, request } from "./session";
import type {
  Checklist,
  ChecklistInput,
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
  save: () => void;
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
          Workers build an offline checklist for a subtask from an approved
          plan. They never move tasks or call a model.
        </p>
        <p>
          {policy.enabled
            ? "Turning this off makes pending results historical. Agent grants stay saved and will apply again if you re-enable workers."
            : "After enabling workers, use Edit agent to grant Checklist to a level 2 agent."}
        </p>
        {error && <div role="alert">{error}</div>}
        <div className="agentRow">
          <button className="outline" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy} onClick={save}>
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

function RecordDetails({ item }: { item: WorkerRecord }) {
  const decision = item.decision;
  return (
    <>
      <Checks item={item} />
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
  const [refresh, reload] = useState(0);
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [selected, select] = useState("");
  const [criterion, edit] = useState("");
  const [include, toggle] = useState(true);
  const [preview, show] = useState<{
    input: ChecklistInput;
    value: ChecklistPreview;
  }>();
  const [reason, explain] = useState("");
  const [status, announce] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const pending = data?.history.find((h) => !h.stale && !h.decision);
  const worker =
    data?.workers.find((a) => a.id === selected && !a.reason) ??
    data?.workers.find((a) => !a.reason);
  const prior = data?.history.filter((h) => h !== pending) ?? [];
  useEffect(() => {
    let active = true;
    request<WorkerActivity>(path + "?taskId=" + taskId, undefined, space)
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    return () => {
      active = false;
    };
  }, [path, taskId, space, refresh]);
  useEffect(() => {
    title.current?.focus();
  }, [preview, data, error]);
  function reset() {
    report("");
    show(undefined);
    setData(undefined);
    explain("");
    reload((n) => n + 1);
  }
  async function submit(action: "preview" | "confirm" | "accept" | "reject") {
    if (!data || busy) return;
    wait(true);
    report("");
    announce("");
    try {
      if (action === "preview" && worker) {
        const input: ChecklistInput = {
          taskId,
          revision: data.revision,
          agentId: worker.id,
          version: worker.version,
          includeDescription: include,
          criterion,
          requestId: crypto.randomUUID(),
        };
        const value = await request<ChecklistPreview>(
          path,
          { op: "preview", ...input },
          space,
        );
        show({ input, value });
      } else if (action === "confirm" && preview) {
        await request(
          path,
          { ...preview.input, op: "confirm", ticket: preview.value.ticket },
          space,
        );
        edit("");
        announce("Checklist ready for a decision.");
        reset();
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
          accepted
            ? "Checklist accepted. The task is unchanged."
            : "Checklist rejected. The task is unchanged.",
        );
        reset();
      } else throw new Error("Refresh worker activity and try again.");
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  const heading = preview
    ? "Preview checklist"
    : pending
      ? "Review checklist"
      : "Worker activity";
  return (
    <Modal
      title="Checklist worker"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="stack agentForm workerBody" aria-busy={busy}>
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
            {preview ? (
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
                    Agent instructions · {preview.value.instructions || "None"}
                  </p>
                </details>
                <p>
                  Project members with agent access can read this result.
                  Confirm within two minutes. Local rules use the task, your
                  criterion and Verify skills. No model or tools run.
                </p>
                <div className="agentRow">
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => show(undefined)}
                  >
                    Back
                  </button>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => submit("confirm")}
                  >
                    Confirm assignment
                  </button>
                </div>
              </>
            ) : pending ? (
              <>
                <RecordDetails item={pending} />
                {data.canAssign && (
                  <>
                    <p>
                      Your decision records the result. It leaves the checks
                      unverified and the task unchanged.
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
                        Accept checklist
                      </button>
                      <button
                        className="outline"
                        disabled={busy}
                        onClick={() => submit("reject")}
                      >
                        Reject checklist
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : data.blocker ? (
              <p role="status">{data.blocker}</p>
            ) : (
              data.canAssign && (
                <>
                  {worker ? (
                    <>
                      <label>
                        Checklist worker
                        <select
                          value={worker.id}
                          onChange={(e) => select(e.target.value)}
                          disabled={busy}
                        >
                          {data.workers.map((a) => (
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
                        Additional criterion (optional)
                        <input
                          value={criterion}
                          disabled={busy}
                          maxLength={400}
                          onChange={(e) => edit(e.target.value)}
                          placeholder="For example, check empty exports"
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
                          Unchecked items become checks. The description may
                          include text from the original plan.
                        </p>
                      </div>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => submit("preview")}
                      >
                        <ClipboardList /> Preview checklist
                      </button>
                    </>
                  ) : (
                    <>
                      <p>
                        Grant Checklist to an eligible level 2 agent in Agents →
                        Edit agent. Check the task team and supervisor limits.
                      </p>
                      {data.workers.map((a) => (
                        <small key={a.id}>
                          {a.name} · {a.reason}
                        </small>
                      ))}
                    </>
                  )}
                </>
              )
            )}
            {!data.canAssign && (
              <p>Assignment and decisions require Run agents and Edit tasks.</p>
            )}
            {!preview && prior.length > 0 && (
              <section className="workerHistory" aria-label="Checklist history">
                <h3>History</h3>
                {prior.map((item) => (
                  <details key={item.id}>
                    <summary>
                      #{item.id} · {item.agent} ·{" "}
                      {item.decision
                        ? item.decision.accepted
                          ? "Accepted"
                          : "Rejected"
                        : "Historical"}
                    </summary>
                    <RecordDetails item={item} />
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
