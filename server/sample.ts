import { stageSource } from "./stage-model";
import { stageSteps, stageSummary, outline } from "./stages";
import { contextPrompt, type ModelProvider } from "./ai";
import type { workspace } from "./api";
import type { Stage, Task } from "../src/model";

function date(days: number) {
  const now = new Date();
  now.setDate(now.getDate() + days);
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
export function seed(store: Awaited<ReturnType<typeof workspace>>) {
  const project = store.createProject({
    name: "Orbit Mobile",
    goal: "Launch the first public beta of Orbit for iOS and Android.",
  });
  function add(
    title: string,
    stage: Stage,
    owner: string,
    priority: Task["priority"],
    label: string,
    days: number,
    description: string,
    extra: Partial<Task> = {},
  ) {
    return store.saveTask({
      projectId: project.id,
      title,
      stage,
      owner,
      priority,
      labels: [label],
      due: date(days),
      description,
      ...extra,
    });
  }
  add(
    "Design the onboarding flow",
    "To Do",
    "Maya Chen",
    "High",
    "Design",
    3,
    "Map the welcome, permissions and first project screens. Include a path to skip setup.",
  );
  add(
    "Set up push notifications",
    "To Do",
    "Alex Kim",
    "Medium",
    "Backend",
    5,
    "Support opt-in notifications for mentions and assignments.",
  );
  add(
    "Write App Store copy",
    "To Do",
    "You",
    "Low",
    "Content",
    7,
    "Draft a short description, keywords and release notes.",
  );
  const auth = add(
    "Build sign-in and sign-up screens",
    "In Progress",
    "You",
    "High",
    "Frontend",
    2,
    "Support email sign-in and account creation, including validation and loading states.",
  );
  add(
    "Connect the activity feed API",
    "In Progress",
    "Noah Patel",
    "Medium",
    "Backend",
    4,
    "Replace placeholder data and support pagination.",
  );
  add(
    "Refine dark mode colors",
    "Review",
    "Maya Chen",
    "Medium",
    "Design",
    1,
    "Check the contrast of buttons and secondary text on both themes.",
  );
  add(
    "Test offline sync",
    "Review",
    "Sofia Lopez",
    "High",
    "QA",
    2,
    "Edit an item offline and verify that it syncs on reconnect.",
  );
  add(
    "Set up the project repository",
    "Done",
    "Alex Kim",
    "Medium",
    "DevOps",
    -4,
    "Initialize the mobile application and continuous integration.",
  );
  add(
    "Define the typography scale",
    "Done",
    "Maya Chen",
    "Low",
    "Design",
    -2,
    "Choose sizes for headings, body text and captions.",
  );
  add(
    "Add email validation",
    "Done",
    "You",
    "Medium",
    "Frontend",
    -1,
    "Explain invalid email addresses inline.",
    { parentId: auth.id },
  );
  add(
    "Handle expired sessions",
    "To Do",
    "Noah Patel",
    "High",
    "Backend",
    6,
    "Return the user to sign-in.",
    { parentId: auth.id },
  );
  add(
    "Explore biometric login",
    "Backlog",
    "You",
    "Low",
    "Research",
    15,
    "Compare platform options.",
    { dependencies: [auth.id] },
  );
  const web = store.createProject({
    name: "Website Redesign",
    goal: "Make the product easier to discover.",
  });
  store.saveTask({
    projectId: web.id,
    title: "Audit the landing page",
    owner: "You",
    labels: ["Design"],
  });
  const system = store.createProject({
    name: "Design System",
    goal: "Unify common components across platforms.",
  });
  store.saveTask({
    projectId: system.id,
    title: "Document button states",
    stage: "In Progress",
    owner: "Maya Chen",
  });
}

// The disposable browser fixture must never probe or run host models.
export const fixtureModel: ModelProvider = {
  models: async () => ["fixture:local"],
  inspectContext: async (name, input) =>
    contextPrompt(
      name,
      "fixture",
      {
        "general.architecture": "qwen35",
        "qwen35.context_length": 8192,
        "tokenizer.ggml.model": "gpt2",
        "tokenizer.ggml.pre": "qwen35",
      },
      input,
    ),
  async prepare(model) {
    return {
      async generate(input) {
        const source = stageSource(input);
        if (source) {
          const stages = outline(source);
          return {
            steps: stageSteps(
              stages,
              stages.map((stage) => ({
                deliverable: "Evidence for " + stage.title,
                doneWhen: "Record a decision on " + stage.title,
              })),
            ),
            summary: stageSummary(stages, source),
            usage: { provider: "Ollama", model },
          };
        }
        return {
          ...(input.rewrite
            ? {
                rewrite: {
                  title: "Review the export format",
                  description:
                    "Check exported values against the original records.",
                },
              }
            : {}),
          ...(input.inspection
            ? {
                inspection: {
                  diagnosis:
                    "The escape helper doubles quotes but does not enclose fields containing commas or line breaks.",
                  recommendation:
                    "Wrap fields containing a comma, double quote, CR or LF in double quotes. Keep the header as one row.",
                  verification:
                    "Retest a field containing both a comma and an embedded quote.",
                },
              }
            : {}),
          ...(input.exercise
            ? {
                file: {
                  body: input.exercise.correction
                    ? [
                        "export function serializeCsv(headers, rows) {",
                        "  const q = String.fromCharCode(34);",
                        '  const field = s => /[,\\r\\n"]/.test(s) ? q + s.replaceAll(q, q + q) + q : s;',
                        "  return [headers, ...rows].map(row => row.map(field).join(',')).join('\\r\\n');",
                        "}",
                      ].join("\n")
                    : [
                        "export function serializeCsv(headers, rows) {",
                        '  const example = "<strong>CSV</strong>";',
                        "  const escape = value => value.replaceAll('\"', '\"\"');",
                        '  return [headers, ...rows].map(row => row.map(escape).join(",")).join("\\r\\n");',
                        "}",
                        "",
                      ].join("\n"),
                },
              }
            : {}),
          ...(input.brief
            ? {
                brief: {
                  findings: "Quote fields containing commas.",
                  openQuestions: "Should empty exports include headers?",
                  nextSteps: "Verify a quoted field and a blank row.",
                },
              }
            : {}),
          summary:
            input.brief || input.exercise || input.inspection
              ? []
              : [
                  input.critique
                    ? "Step 2 should record the decision even when publication is deferred."
                    : input.question
                      ? "Check empty results and fields that contain commas."
                      : "Confirm the release checklist.",
                ],
          steps: input.planning
            ? [
                {
                  phase: "Verify",
                  title: "Check the release",
                  description: "Review on both platforms.",
                  needs: [],
                },
              ]
            : [],
          usage: {
            provider: "Ollama",
            model,
            inputTokens: 120,
            outputTokens: 30,
          },
        };
      },
    };
  },
};
