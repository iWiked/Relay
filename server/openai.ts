import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  decode,
  instructions,
  readJSON,
  type ModelInput,
  type Draft,
} from "./ai";
import type { Context } from "./directory";
import { Invalid } from "./identity";
import {
  stageSource,
  stageResult,
  stageInstructions,
  stageFormat,
} from "./stage-model";
import { phases, type CloudBudget, type Preview } from "../src/agents";

const model = "gpt-5-mini-2025-08-07";
// Standard rates in millionths of USD per token, without caching discounts.
// https://developers.openai.com/api/docs/models/gpt-5-mini
const cost = (input: number, output: number) =>
  Math.ceil(input / 4) + output * 2;
const maxOutput = 4096;
// Allow 64 KiB of request JSON plus headroom for input formatting.
const reserveMicros = 30000;
export type OpenAIConfig = {
  email: string;
  key: string;
  limitMicros: number;
  send: typeof fetch;
};

export function openAIConfig(
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
): OpenAIConfig | undefined {
  const value = env.RELAY_OPENAI_MONTHLY_CENTS ?? "0";
  if (!/^\d{1,7}$/.test(value))
    throw Error(
      "RELAY_OPENAI_MONTHLY_CENTS must be a nonnegative integer of up to seven digits.",
    );
  if (!Number(value)) return;
  const key = env.RELAY_OPENAI_API_KEY?.trim();
  const email = env.RELAY_OPENAI_OWNER_EMAIL?.trim().toLowerCase();
  if (!key || !email)
    throw Error(
      "Set the Relay OpenAI key and owner email before enabling a nonzero budget.",
    );
  return { email, key, limitMicros: Number(value) * 10000, send };
}

function body(input: ModelInput) {
  const source = stageSource(input);
  const string = { type: "string" };
  const summary = { type: "array", items: string };
  const steps = {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: string,
        description: string,
        phase: { type: "string", enum: phases },
      },
      required: ["title", "description", "phase"],
    },
  };
  const properties = input.planning ? { summary, steps } : { summary };
  const schema = {
    type: "object",
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
  return JSON.stringify({
    model,
    store: false,
    service_tier: "default",
    instructions: source
      ? stageInstructions(source)
      : instructions(input.planning, !!input.focus),
    input: JSON.stringify(input),
    reasoning: { effort: "minimal" },
    max_output_tokens: maxOutput,
    text: {
      format: {
        type: "json_schema",
        name: "relay_draft",
        strict: true,
        schema: source ? z.toJSONSchema(stageFormat) : schema,
      },
    },
  });
}

const completed = z.object({
  status: z.literal("completed"),
  output: z.array(z.unknown()),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }),
});
const message = z.object({
  type: z.literal("message"),
  role: z.literal("assistant"),
  content: z.tuple([
    z.object({ type: z.literal("output_text"), text: z.string() }),
  ]),
});

export function cloudProvider(db: Database.Database, config?: OpenAIConfig) {
  // The budget belongs to this Relay installation, independent of project edits or deletion.
  db.exec(
    "CREATE TABLE IF NOT EXISTS ai_spend(month TEXT PRIMARY KEY, used INTEGER NOT NULL)",
  );
  const month = () => new Date().toISOString().slice(0, 7);
  const used = (key: string) =>
    Number(
      db.prepare("SELECT used FROM ai_spend WHERE month=?").pluck().get(key) ??
        0,
    );
  function allowed(c: Context) {
    return (
      c.org.kind === "Personal" &&
      c.me.role === "Owner" &&
      config?.email === c.actor.email.toLowerCase()
    );
  }
  function budget(c: Context): CloudBudget | undefined {
    if (c.org.kind !== "Personal" || c.me.role !== "Owner") return;
    const enabled = allowed(c);
    return {
      model,
      reserveMicros,
      limitMicros: enabled ? config!.limitMicros : 0,
      usedMicros: enabled ? used(month()) : 0,
    };
  }
  function requireBudget(c: Context) {
    const available = budget(c);
    if (!config || !available?.limitMicros)
      throw new Invalid("OpenAI is disabled for this workspace.", 403);
    if (available.usedMicros + reserveMicros > available.limitMicros)
      throw new Invalid(
        "Insufficient monthly OpenAI budget for another request.",
        429,
      );
    return available;
  }
  // One outstanding confirmation per session. No task text is retained here.
  const tickets = new Map<
    string,
    { id: string; expires: number; scope: string }
  >();
  function preview(c: Context, scope: string, input: ModelInput): Preview {
    const current = requireBudget(c);
    if (Buffer.byteLength(body(input)) > 65536)
      throw new Invalid("Shorten the task or agent instructions for OpenAI.");
    const ticket = randomUUID();
    for (const [session, t] of tickets)
      if (t.expires <= Date.now()) tickets.delete(session);
    tickets.set(c.actor.session, {
      id: ticket,
      expires: Date.now() + 120000,
      scope,
    });
    return { budget: current, ticket, content: JSON.stringify(input, null, 2) };
  }
  function reserve(c: Context, scope: string, ticket: string) {
    requireBudget(c);
    const pending = tickets.get(c.actor.session);
    if (
      !pending ||
      pending.id !== ticket ||
      pending.scope !== scope ||
      pending.expires <= Date.now()
    )
      throw new Invalid(
        "Review the current task and confirm a new OpenAI request.",
        409,
      );
    tickets.delete(c.actor.session);
    const key = month();
    db.prepare(
      "INSERT INTO ai_spend VALUES(?,?) ON CONFLICT(month) DO UPDATE SET used=used+excluded.used",
    ).run(key, reserveMicros);
    return key;
  }
  async function generate(input: ModelInput, key: string): Promise<Draft> {
    if (!config) throw new Invalid("OpenAI is disabled.", 403);
    let raw: unknown;
    try {
      raw = await readJSON(
        await config.send("https://api.openai.com/v1/responses", {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + config.key,
            "Content-Type": "application/json",
          },
          body: body(input),
          signal: AbortSignal.timeout(90000),
        }),
      );
    } catch {
      throw new Invalid(
        "OpenAI request failed. The budget reservation is retained because usage is unknown.",
        502,
      );
    }
    const response = completed.safeParse(raw);
    if (!response.success)
      throw new Invalid(
        "Incomplete OpenAI response. The budget reservation is retained.",
        502,
      );
    const { input_tokens: inputTokens, output_tokens: outputTokens } =
      response.data.usage;
    const costMicros = cost(inputTokens, outputTokens);
    db.prepare("UPDATE ai_spend SET used=used+? WHERE month=?").run(
      costMicros - reserveMicros,
      key,
    );
    const messages = response.data.output
      .map((x) => message.safeParse(x))
      .filter((m) => m.success);
    if (messages.length !== 1)
      throw new Invalid(
        "OpenAI declined or did not return a usable draft.",
        502,
      );
    try {
      return {
        ...(stageSource(input)
          ? stageResult(stageSource(input)!, messages[0].data.content[0].text)
          : decode(messages[0].data.content[0].text, input.planning)),
        usage: {
          provider: "OpenAI",
          model,
          inputTokens,
          outputTokens,
          costMicros,
        },
      };
    } catch {
      throw new Invalid(
        "OpenAI returned a draft that did not pass Relay’s checks.",
        502,
      );
    }
  }
  return { budget, preview, reserve, generate, model };
}
