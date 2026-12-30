import { z } from "zod";
export const columns = ["To Do", "In Progress", "Review", "Done"] as const;
export const stages = ["Backlog", ...columns] as const;
export const priorities = ["Urgent", "High", "Medium", "Low"] as const;
const id = z.number().int().positive();
const name = z.string().trim().min(1).max(80);
export const stageName = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[^\x00-\x1f]+$/);
export const workflowInput = z
  .array(z.strictObject({ from: stageName.nullable(), name: stageName }))
  .max(10);
export type WorkflowInput = z.infer<typeof workflowInput>;
export const filters = z.strictObject({
  search: z.string().max(250),
  priority: z.union([z.enum(priorities), z.literal("")]),
  owner: z.string().max(254),
  status: z.string().max(32),
  label: z.string().max(32),
  team: z.string().max(80),
  due: z.enum(["", "Overdue", "Next 7 days", "No due date"]),
  sort: z.enum(["", "Priority", "Due date", "Newest"]),
  blocked: z.boolean(),
});
export type Filters = z.infer<typeof filters>;
export const emptyFilters: Filters = {
  search: "",
  priority: "",
  owner: "",
  status: "",
  label: "",
  team: "",
  due: "",
  sort: "",
  blocked: false,
};
export const savedView = z.strictObject({
  projectId: id,
  name,
  mode: z.enum(["List", "Board", "Backlog", "Timeline", "Calendar"]),
  filters,
});
export type SavedView = z.infer<typeof savedView>;
export const projectInput = z.strictObject({
  name,
  goal: z.string().trim().max(500).default(""),
});
export const project = projectInput.extend({
  id,
  key: z.string(),
  columns: z.array(stageName),
  revision: id,
});
const date = z.union([z.literal(""), z.iso.date()]);
export const taskFields = z.strictObject({
  title: z.string().trim().min(1).max(180),
  description: z.string().trim().max(10000),
  stage: stageName,
  priority: z.enum(priorities),
  owner: z.string().trim().max(254),
  team: z.string().trim().max(80),
  labels: z.array(z.string().trim().min(1).max(32)).max(12),
  start: date,
  due: date,
  parentId: id.nullable(),
  dependencies: z.array(id).max(100),
});
export const defaults: TaskFields = {
  title: "",
  description: "",
  stage: "To Do",
  priority: "Medium",
  owner: "",
  team: "",
  labels: [],
  start: "",
  due: "",
  parentId: null,
  dependencies: [],
};
export const task = taskFields.extend({
  id,
  projectId: id,
  key: z.string(),
  creator: name,
  state: z.enum(["Active", "Archived", "Trash"]),
  revision: id,
});
export const snapshot = z.object({
  permissions: z.record(z.string(), z.array(z.string())),
  projects: z.array(project),
  tasks: z.array(task),
  inactive: z.array(task),
  views: z.array(savedView),
  notifications: z.array(
    z.object({
      id,
      taskId: id,
      message: z.string(),
      time: z.string(),
      seen: z.number(),
    }),
  ),
  activity: z.array(
    z.object({
      projectId: id,
      taskId: id.nullable(),
      message: z.string(),
      actor: z.string(),
      details: z.string(),
      time: z.string(),
    }),
  ),
  comments: z.array(
    z.object({
      id,
      taskId: id,
      author: name,
      body: z.string(),
      time: z.string(),
    }),
  ),
  files: z.array(
    z.object({ id, taskId: id, name: z.string(), size: z.number() }),
  ),
});
export type Workspace = z.infer<typeof snapshot>;
export type Project = z.infer<typeof project>;
export type Task = z.infer<typeof task>;
export type TaskFields = z.infer<typeof taskFields>;
export type Stage = Task["stage"];
