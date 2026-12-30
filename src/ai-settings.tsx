import { useEffect, useState } from "react";
import type { AISettings, CloudBudget, Preview } from "./agents";
import { request, message } from "./session";
import { Modal } from "./ui";

export function ModelSettings({
  ai,
  cloud,
  path,
  space,
  busy,
  error,
  save,
  close,
}: {
  ai: AISettings;
  cloud?: CloudBudget;
  path: string;
  space: number;
  busy: boolean;
  error: string;
  save: (input: object) => Promise<void>;
  close: () => void;
}) {
  const [models, list] = useState<string[]>([]);
  const [loading, wait] = useState(false);
  const [problem, report] = useState("");
  const [model, pick] = useState(ai.model);
  const [warming, warm] = useState(false);
  const [ready, markReady] = useState(false);
  async function warmup() {
    report("");
    warm(true);
    markReady(false);
    try {
      await request(
        path,
        { op: "warmup", settingsRevision: ai.revision },
        space,
      );
      markReady(true);
    } catch (e) {
      report(message(e));
    } finally {
      warm(false);
    }
  }
  async function scan() {
    markReady(false);
    wait(true);
    report("");
    try {
      const data = await request<{ models: string[] }>(
        path + "/models",
        undefined,
        space,
      );
      list(data.models);
      if (!data.models.length)
        report(
          "No supported local models found. Install a text model in Ollama, then try again.",
        );
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="AI settings"
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack agentForm"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || loading || warming) return;
          const form = new FormData(e.currentTarget);
          void save({
            op: "ai",
            revision: ai.revision,
            model,
            dailyLimit: Number(form.get("limit")),
          });
        }}
      >
        <p>
          Choose one local model for this project. People with Run agents can
          request drafts. Automatic triggers always use local rules.
        </p>
        <button
          type="button"
          className="outline"
          disabled={loading || busy || warming}
          onClick={scan}
        >
          {loading ? "Checking Ollama…" : "Find local models"}
        </button>
        {problem && <div role="alert">{problem}</div>}
        <label>
          Ollama model
          <select
            value={model}
            onChange={(e) => {
              pick(e.target.value);
              markReady(false);
              report("");
            }}
            disabled={busy || loading || warming}
          >
            <option value="">Off · Local rules only</option>
            {[...new Set([ai.model, ...models].filter(Boolean))].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        {model && (
          <>
            <small>
              Relay loads the model automatically on its first run.{" "}
              {model === ai.model
                ? "You can also load it now without sending task text or using an attempt."
                : "Save this model to warm it up ahead of time."}
            </small>
            {model === ai.model && (
              <>
                <button
                  type="button"
                  className="outline"
                  disabled={busy || loading || warming}
                  onClick={warmup}
                >
                  {warming ? "Warming up…" : "Warm up model"}
                </button>
                <small role="status">
                  {warming
                    ? "Loading " +
                      model +
                      " locally. This can take up to three minutes."
                    : ready
                      ? model +
                        " is ready. Ollama can unload it after inactivity."
                      : ""}
                </small>
              </>
            )}
          </>
        )}
        <label>
          Daily attempts per project
          <input
            name="limit"
            defaultValue={ai.dailyLimit}
            type="number"
            min="1"
            max="50"
            required
            disabled={busy}
          />
        </label>
        <small>
          {ai.used} local attempts used today. Failures count. Resets at
          midnight UTC.
        </small>
        <p>
          Relay sends the task title, description, priority, project goal,
          skills and agent instructions to Ollama on this computer. Keep
          sensitive information out of these fields. OpenAI requires separate
          confirmation.
        </p>
        {cloud && (
          <details>
            <summary>OpenAI · {dollars(cloud.limitMicros)} monthly cap</summary>
            <p>
              {cloud.limitMicros
                ? "The server reserves " +
                  dollars(cloud.reserveMicros) +
                  " per request and reconciles estimated usage. Confirm every request before it leaves Relay."
                : "Disabled. The server requires a dedicated API key, a verified owner email and a positive monthly cap. See the Phase 3 guide. Never paste API keys into a task."}
            </p>
          </details>
        )}
        {error && <div role="alert">{error}</div>}
        <footer>
          <button
            type="button"
            className="outline"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </button>
          <button className="primary" disabled={loading || busy || warming}>
            Save AI settings
          </button>
        </footer>
      </form>
    </Modal>
  );
}

export function dollars(micros: number, digits = 2) {
  return "$" + (micros / 1000000).toFixed(digits);
}

export function CloudReview({
  input,
  path,
  space,
  busy,
  close,
  confirm,
}: {
  input: object;
  path: string;
  space: number;
  busy: boolean;
  close: () => void;
  confirm: (ticket: string) => Promise<void>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [problem, report] = useState("");
  useEffect(() => {
    let active = true;
    request<Preview>(path, { op: "preview", ...input }, space)
      .then((p) => {
        if (active) setPreview(p);
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    return () => {
      active = false;
    };
  }, [input, path, space]);
  return (
    <Modal
      title="Review OpenAI request"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="stack agentForm">
        {problem ? (
          <div role="alert">{problem}</div>
        ) : !preview ? (
          <p>Preparing preview…</p>
        ) : (
          <>
            <p>
              These fields will be sent to OpenAI ({preview.budget.model}).
              Check for sensitive information before continuing.
            </p>
            <textarea
              aria-label="Data sent to OpenAI"
              readOnly
              value={preview.content}
              rows={10}
            />
            <p>
              Relay reserves {dollars(preview.budget.reserveMicros)} against
              your {dollars(preview.budget.limitMicros)} monthly cap. Usage is
              estimated from reported tokens. If usage is unknown, the full
              reservation counts.
            </p>
            <small>
              Confirmation expires in two minutes. Generated tasks still require
              approval.
            </small>
          </>
        )}
        <footer>
          <button className="outline" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy || !preview}
            onClick={() => preview && confirm(preview.ticket)}
          >
            {busy ? "Drafting…" : "Send to OpenAI"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
