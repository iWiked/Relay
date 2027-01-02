import { useState } from "react";
import { Modal } from "./ui";
import { priorities } from "./model";
import {
  agentInput,
  autonomy,
  fromTemplate,
  phases,
  templates,
  specialties,
  type Specialty,
  type Agent,
  type AgentPanel,
  type Definition,
} from "./agents";
import type { Management } from "./session";

export type AgentDialog =
  | { kind: "agent"; agent?: Agent; copy?: boolean }
  | { kind: "skill" }
  | { kind: "policy"; scope: "workspace" | "project" };
type Props = {
  dialog: AgentDialog;
  panel: AgentPanel;
  org: Management;
  busy: boolean;
  error: string;
  close: () => void;
  save: (body: object) => Promise<void>;
};
function Levels({
  value,
  set,
  label,
}: {
  value: number;
  set: (n: number) => void;
  label: string;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => set(Number(e.target.value))}>
        {autonomy.map((name, i) => (
          <option key={name} value={i} disabled={i > 2}>
            {i} · {name}
            {i > 2 ? " (planned)" : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
function AgentFields({
  agent,
  copy,
  panel,
  org,
  body,
  set,
}: {
  agent?: Agent;
  copy?: boolean;
  panel: AgentPanel;
  org: Management;
  body: Definition;
  set: (d: Definition) => void;
}) {
  const root = agent?.id === "supervisor" && !copy;
  const previous = panel.versions.filter((v) => v.id === agent?.id);
  const update = (patch: Partial<Definition>) => set({ ...body, ...patch });
  return (
    <>
      <div className="agentPair">
        {!agent ? (
          <label>
            Template
            <select
              defaultValue="-1"
              onChange={(e) => set(fromTemplate(Number(e.target.value)))}
            >
              <option value="-1">Start from scratch</option>
              {templates.map((t, i) => (
                <option key={t.name} value={i}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          !copy && (
            <label>
              Load version
              <select
                defaultValue={agent.version}
                onChange={(e) => {
                  const old = previous.find(
                    (v) => v.version === Number(e.target.value),
                  )!;
                  set(agentInput.strip().parse(old));
                }}
              >
                {previous.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version} · {v.name}
                  </option>
                ))}
              </select>
            </label>
          )
        )}
        <label>
          Agent name
          <input
            value={body.name}
            required
            maxLength={64}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
      </div>
      <div className="agentPair">
        <Levels
          label="Autonomy"
          value={body.level}
          set={(level) => update({ level })}
        />
        {!root && (
          <label>
            Reports to
            <select
              value={body.reportsTo}
              onChange={(e) => update({ reportsTo: e.target.value })}
            >
              {panel.agents
                .filter((a) => a.supervisor && (copy || a.id !== agent?.id))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {!root && (
        <div className="agentPair">
          <label className="tick">
            <input
              type="checkbox"
              checked={body.supervisor}
              onChange={(e) => update({ supervisor: e.target.checked })}
            />{" "}
            Can supervise agents
          </label>
          {org.kind !== "Personal" && (
            <label>
              Team scope
              <select
                value={body.team}
                onChange={(e) => update({ team: e.target.value })}
              >
                <option value="">Inherit project or supervisor</option>
                {org.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <label>
        Specialty
        <select
          value={body.specialty ?? ""}
          onChange={(e) =>
            update({
              specialty: (e.target.value || undefined) as Specialty | undefined,
            })
          }
        >
          <option value="">Infer from skills</option>
          {specialties.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label>
        Instructions for each step
        <textarea
          value={body.instructions}
          maxLength={1000}
          onChange={(e) => update({ instructions: e.target.value })}
          placeholder="Include test evidence and a short handoff note."
        />
      </label>
      <fieldset className="agentSkills">
        <legend>Skills · choose 1–8</legend>
        {panel.skills.map((s) => (
          <label key={s.id} className="tick" title={s.description}>
            <input
              type="checkbox"
              checked={body.skills.includes(s.id)}
              onChange={(e) =>
                update({
                  skills: e.target.checked
                    ? [...body.skills, s.id]
                    : body.skills.filter((x) => x !== s.id),
                })
              }
            />
            {s.name} <small>{s.phase}</small>
          </label>
        ))}
      </fieldset>
      <div>
        <label className="tick">
          <input
            type="checkbox"
            checked={!!body.checklist}
            disabled={!panel.workers.enabled && !body.checklist}
            onChange={(e) => update({ checklist: e.target.checked })}
          />
          Grant Checklist
        </label>
        <label className="tick">
          <input
            type="checkbox"
            checked={!!body.brief}
            disabled={!panel.workers.briefs && !body.brief}
            onChange={(e) => update({ brief: e.target.checked })}
          />
          Grant Ollama brief
        </label>
        <label className="tick">
          <input
            type="checkbox"
            checked={!!body.codeDraft}
            disabled={!panel.workers.drafts && !body.codeDraft}
            onChange={(e) => update({ codeDraft: e.target.checked })}
          />
          Grant Code draft
        </label>
        <small>
          Requires an owner to enable code drafts and an eligible local model.
          Proposals are text only.
        </small>
        <label className="tick">
          <input
            type="checkbox"
            checked={!!body.codeReview}
            disabled={!panel.workers.drafts && !body.codeReview}
            onChange={(e) => update({ codeReview: e.target.checked })}
          />
          Grant Draft review
        </label>
        <small>
          Review another worker’s file with local Ollama. Requires code drafts,
          the Review skill and effective level 2. Advice only.
        </small>
        {!panel.workers.briefs && (
          <small>
            Workspace owners can turn on briefs under Checklist workers.
          </small>
        )}
        <small>
          {panel.workers.enabled
            ? "Requires effective level 2 and a matching task team. Builds unverified checks offline."
            : "A workspace owner can enable Checklist workers in Agents."}
        </small>
      </div>
      <details open={body.onCreate || !!body.everyHours}>
        <summary>
          Automatic triggers{" "}
          {body.onCreate || body.everyHours ? "· On" : "· Off"}
        </summary>
        <p>
          Manual runs are always available when enabled. Automatic runs use your
          project permissions. They consider unfinished top-level tasks and
          never approve plans.
        </p>
        <label className="tick">
          <input
            type="checkbox"
            checked={body.onCreate}
            onChange={(e) => update({ onCreate: e.target.checked })}
          />{" "}
          On new task
        </label>
        <div className="agentPair">
          <label>
            Schedule
            <select
              value={body.everyHours}
              onChange={(e) =>
                update({
                  everyHours: agentInput.shape.everyHours.parse(
                    Number(e.target.value),
                  ),
                })
              }
            >
              <option value={0}>Off</option>
              <option value={1}>Hourly</option>
              <option value={24}>Every day</option>
              <option value={168}>Every week</option>
            </select>
          </label>
          <label>
            Priority condition
            <select
              value={body.priority}
              onChange={(e) =>
                update({
                  priority: agentInput.shape.priority.parse(e.target.value),
                })
              }
            >
              <option value="">All priorities</option>
              {priorities.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <label>
            Cooldown (minutes)
            <input
              type="number"
              min="0"
              max="1440"
              required
              value={body.cooldown}
              onChange={(e) => update({ cooldown: Number(e.target.value) })}
            />
          </label>
          <label>
            Automatic runs per day
            <input
              type="number"
              min="1"
              max="50"
              required
              value={body.dailyLimit || ""}
              onChange={(e) => update({ dailyLimit: Number(e.target.value) })}
            />
          </label>
        </div>
      </details>
      <small>
        Save to publish a new version. Saving resets this agent’s schedule.
        Automatic rules require both run and management permissions.
      </small>
    </>
  );
}
export function AgentEditor({
  dialog,
  panel,
  org,
  save,
  busy,
  error,
  close,
}: Props) {
  const agent = dialog.kind === "agent" ? dialog.agent : undefined;
  const copy = dialog.kind === "agent" && dialog.copy;
  const [body, set] = useState<Definition>(() => {
    if (!agent) return fromTemplate(-1);
    const original = agentInput.strip().parse(agent);
    return copy
      ? {
          ...original,
          checklist: false,
          brief: false,
          codeDraft: false,
          codeReview: false,
          name: ("Copy of " + agent.name).slice(0, 64),
          reportsTo: original.reportsTo || "supervisor",
          onCreate: false,
          everyHours: 0,
        }
      : original;
  });
  const policy = dialog.kind === "policy" ? panel[dialog.scope] : undefined;
  const [limit, cap] = useState(policy?.limit ?? 2);
  const title =
    dialog.kind === "policy"
      ? dialog.scope === "workspace"
        ? "Workspace policy"
        : "Project policy"
      : dialog.kind === "skill"
        ? "New skill"
        : copy
          ? "Duplicate agent"
          : agent
            ? "Edit agent"
            : "New agent";
  return (
    <Modal
      title={title}
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        inert={busy}
        className="stack agentForm"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          const form = new FormData(e.currentTarget);
          if (dialog.kind === "policy")
            void save({
              op: "policy",
              scope: dialog.scope,
              revision: policy!.revision,
              limit,
              supervisor: form.get("supervisor") ?? "",
            });
          else if (dialog.kind === "skill")
            void save({
              op: "skill",
              body: Object.fromEntries(form.entries()),
            });
          else
            void save({
              op: "agent",
              id: copy ? undefined : agent?.id,
              version: copy ? 0 : (agent?.version ?? 0),
              body,
            });
        }}
      >
        {dialog.kind === "policy" ? (
          <>
            <p>
              The lowest limit across workspace, project and supervisors wins.
              Changes invalidate pending proposals{" "}
              {dialog.scope === "workspace"
                ? "across the workspace"
                : "in this project"}
              .
            </p>
            <Levels label="Maximum autonomy" value={limit} set={cap} />
            {dialog.scope === "workspace" && org.kind !== "Personal" && (
              <label>
                Organization supervisor
                <input
                  name="supervisor"
                  defaultValue={policy?.supervisor}
                  maxLength={64}
                  placeholder="Optional supervisor name"
                />
              </label>
            )}
            <small>
              0 stops all runs. 1 gives suggestions. 2 allows proposals for
              human approval. Higher levels are unavailable.
            </small>
          </>
        ) : dialog.kind === "skill" ? (
          <>
            <p>
              Define a reusable step for agents in this project. Skills are
              fixed once created so existing versions stay reproducible.
            </p>
            <label>
              Skill name
              <input name="name" required maxLength={64} />
            </label>
            <label>
              Phase
              <select name="phase" defaultValue="Work">
                {phases.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              Step title
              <input
                name="step"
                maxLength={160}
                required
                placeholder="Test {task}"
              />
            </label>
            <small>Use {"{task}"} to insert the parent title.</small>
            <label>
              Step instructions
              <textarea name="description" required maxLength={600} />
            </label>
          </>
        ) : (
          <AgentFields {...{ agent, copy, panel, org, body, set }} />
        )}
        {error && <div role="alert">{error}</div>}
        <footer>
          <button className="outline" type="button" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              (dialog.kind === "agent" &&
                (!body.skills.length || body.skills.length > 8))
            }
          >
            {dialog.kind === "policy"
              ? "Save policy"
              : dialog.kind === "skill"
                ? "Create skill"
                : agent && !copy
                  ? "Save new version"
                  : "Create agent"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
