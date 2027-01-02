import { useEffect, useState } from "react";
import {
  effective,
  lineage,
  type Agent,
  type AgentPanel,
  type Run,
} from "./agents";
import type { Task } from "./model";
import { message, request, type Management } from "./session";

type Text = Pick<Task, "title" | "description">;
type Context = { parent?: Task; children: Task[] };
export function related(
  task: Task,
  tasks: Task[],
  agent: Agent,
  panel: AgentPanel,
  org: Management,
): Context {
  const chain = lineage(agent, panel.agents);
  const eligible = tasks.filter(
    (t) =>
      t.projectId === task.projectId &&
      t.state === "Active" &&
      (t.id === task.parentId || t.parentId === task.id) &&
      chain.length &&
      chain.every(
        (a) =>
          !a.team ||
          org.teams.some((team) => team.id === a.team && team.name === t.team),
      ),
  );
  return {
    parent: eligible.find((t) => t.id === task.parentId),
    children: eligible.filter((t) => t.parentId === task.id),
  };
}
export function references(context: Context, excluded: number[]) {
  const selected = context.children.filter((t) => !excluded.includes(t.id));
  return {
    parentRevision:
      context.parent && !excluded.includes(context.parent.id)
        ? context.parent.revision
        : undefined,
    children: selected.length
      ? selected.map(({ id, revision }) => ({ id, revision }))
      : undefined,
  };
}
export function RelatedTasks({
  context,
  excluded,
  setExcluded,
  disabled,
}: {
  context: Context;
  excluded: number[];
  setExcluded: (ids: number[]) => void;
  disabled: boolean;
}) {
  const items = context.parent
    ? [context.parent, ...context.children]
    : context.children;
  if (!items.length) return null;
  return (
    <div className="agentFocus">
      {items.map((t) => (
        <div key={t.id}>
          <label className="agentParent">
            <input
              type="checkbox"
              disabled={disabled}
              checked={!excluded.includes(t.id)}
              onChange={(e) =>
                setExcluded(
                  e.target.checked
                    ? excluded.filter((id) => id !== t.id)
                    : [...excluded, t.id],
                )
              }
            />
            {context.parent === t ? "Include parent task" : "Include subtask"} ·{" "}
            {t.key} {t.title} · {t.stage}
          </label>
          {!excluded.includes(t.id) && t.description && (
            <details>
              <summary>View description</summary>
              <p>{t.description}</p>
            </details>
          )}
        </div>
      ))}
      <small>
        Ollama gets the checked titles, descriptions and subtask stages. Local
        rules use the selected parent and match active subtasks locally. OpenAI
        and saved-note requests exclude this selection. Numbered stages are
        matched locally against all active subtasks, including unchecked ones.
        To fit long numbered plans, Relay may omit unchanged text from earlier
        approved steps.
      </small>
    </div>
  );
}
type Props = {
  task: Task;
  tasks: Task[];
  org: Management;
  busy: boolean;
  space: number;
};
export function TaskRevision({
  task,
  tasks,
  org,
  space,
  busy,
  draft,
  apply,
}: Props & { draft: Text; apply: (v: Text) => void }) {
  const [show, toggle] = useState(false);
  const [panel, load] = useState<AgentPanel>();
  const [error, report] = useState("");
  const [direction, correct] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const [preview, offer] = useState<{ input: string; result: Text }>();
  const [pending, wait] = useState(false);
  const path = "projects/" + task.projectId + "/agents";
  useEffect(() => {
    if (!show) return;
    const ac = new AbortController();
    load(undefined);
    report("");
    request<AgentPanel>(path, undefined, space, ac.signal)
      .then((d) => {
        if (!ac.signal.aborted) load(d);
      })
      .catch((e) => {
        if (!ac.signal.aborted) report(message(e));
      });
    return () => ac.abort();
  }, [show, path, space]);
  if (!show)
    return (
      <button
        type="button"
        className="outline"
        disabled={busy}
        onClick={() => toggle(true)}
      >
        Regenerate with context
      </button>
    );
  const planner = panel?.agents.find((a) => a.id === "planner");
  const context =
    planner && panel
      ? related(task, tasks, planner, panel, org)
      : { children: [] };
  const selected = references(context, excluded);
  const payload =
    planner && panel
      ? {
          op: "generate",
          rewrite: { title: draft.title, description: draft.description },
          ...selected,
          agentId: planner.id,
          taskId: task.id,
          version: planner.version,
          revision: task.revision,
          settingsRevision: panel.ai.revision,
          direction: direction.trim() || undefined,
        }
      : undefined;
  const input = JSON.stringify(payload);
  const visible =
    preview && preview.input === input ? preview.result : undefined;
  const disabled = busy || pending;
  async function generate() {
    if (!payload || disabled) return;
    wait(true);
    report("");
    offer(undefined);
    try {
      const result = await request<{ preview: Text }>(path, payload, space);
      offer({ input, result: result.preview });
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <section className="agentAsk">
      <b>Regenerate task</b>
      {error && <p role="alert">{error}</p>}
      {!panel ? (
        !error && <small>Loading agent settings…</small>
      ) : !planner || !effective(planner, panel) ? (
        <small>Enable the Planner in Agents to rewrite a task.</small>
      ) : !panel.ai.model ? (
        <small>Choose a local model in Agents → AI settings first.</small>
      ) : (
        <>
          <small>
            Planner · {panel.ai.model} · One local attempt. Uses the title and
            description above, including unsaved edits. The result stays here
            until you save it.
          </small>
          <RelatedTasks
            context={context}
            excluded={excluded}
            setExcluded={setExcluded}
            disabled={disabled}
          />
          <label>
            Extra context or corrections
            <textarea
              value={direction}
              rows={3}
              maxLength={600}
              disabled={disabled}
              placeholder="What was wrong? What should the new draft preserve or change?"
              onChange={(e) => correct(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </label>
          <button
            className="outline"
            type="button"
            disabled={disabled || !draft.title.trim()}
            onClick={generate}
          >
            {pending ? "Drafting locally…" : "Preview rewrite"}
          </button>
          {visible && (
            <div className="agentFocus">
              <b>{visible.title}</b>
              <p>{visible.description}</p>
              <button
                type="button"
                className="primary"
                disabled={disabled}
                onClick={() => {
                  apply(visible);
                  offer(undefined);
                  toggle(false);
                }}
              >
                Use draft
              </button>
            </div>
          )}
          {preview && !visible && (
            <small>The input changed. Generate another preview.</small>
          )}
        </>
      )}
      <button
        type="button"
        className="text"
        disabled={disabled}
        onClick={() => {
          toggle(false);
          offer(undefined);
          correct("");
          setExcluded([]);
        }}
      >
        Cancel rewrite
      </button>
    </section>
  );
}
export function PlanRevision({
  panel,
  run,
  task,
  tasks,
  org,
  busy,
  save,
}: Omit<Props, "space"> & {
  panel: AgentPanel;
  run: Run;
  save: (input: object) => Promise<void>;
}) {
  const [show, toggle] = useState(false);
  const [direction, correct] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const agent = panel.agents.find((a) => a.id === run.agentId);
  const fromAnswer = run.state === "Suggested" && !!run.analysis?.question;
  if (
    !agent ||
    effective(agent, panel) !== 2 ||
    (!fromAnswer && (run.state !== "Pending" || !run.steps.length)) ||
    run.notes?.length ||
    task.stage === "Done" ||
    task.state !== "Active"
  )
    return null;
  if (!show)
    return (
      <button
        className="outline"
        disabled={busy}
        onClick={() => {
          if (fromAnswer)
            correct(
              "Turn this answer into concrete tasks with deliverables and completion checks. Preserve the current task requirements.",
            );
          toggle(true);
        }}
      >
        {fromAnswer ? "Draft plan from answer" : "Regenerate plan"}
      </button>
    );
  const context = related(task, tasks, agent, panel, org);
  const refs = references(context, excluded);
  return (
    <div className="agentAsk">
      <strong>
        {fromAnswer ? "Use answer" : "Revise plan"} #{run.id}
      </strong>
      {!panel.ai.model ? (
        <small>Choose an Ollama model in AI settings first.</small>
      ) : (
        <>
          <small>
            Send the current task and{" "}
            {fromAnswer ? "this answer" : "the previous proposal"} to{" "}
            {panel.ai.model} for one local attempt.
            {!fromAnswer &&
              " Numbered plans use previous step titles only."}{" "}
            The new proposal needs approval. The original stays in history.
          </small>
          <RelatedTasks
            context={context}
            excluded={excluded}
            setExcluded={setExcluded}
            disabled={busy}
          />
          <label>
            What should change?
            <textarea
              rows={3}
              maxLength={600}
              disabled={busy}
              value={direction}
              onChange={(e) => correct(e.target.value)}
              placeholder="Which assumptions were wrong? Give an example of the result you need."
            />
          </label>
          {run.parentContext && !refs.parentRevision && (
            <small>
              Include the original parent to revise a plan based on its content.
            </small>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              !direction.trim() ||
              !!(run.parentContext && !refs.parentRevision) ||
              panel.ai.used >= panel.ai.dailyLimit
            }
            onClick={() =>
              save({
                op: "generate",
                agentId: agent.id,
                version: agent.version,
                taskId: task.id,
                revision: task.revision,
                ...refs,
                settingsRevision: panel.ai.revision,
                direction: direction.trim(),
                retryOf: run.id,
              })
            }
          >
            {fromAnswer ? "Generate plan" : "Generate revised plan"}
          </button>
          {panel.ai.used >= panel.ai.dailyLimit && (
            <small>Daily attempt limit reached. Resets at midnight UTC.</small>
          )}
        </>
      )}
      <button className="text" disabled={busy} onClick={() => toggle(false)}>
        Cancel revision
      </button>
    </div>
  );
}
