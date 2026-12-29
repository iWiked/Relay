import { z } from "zod";
export const columns = ["To Do", "In Progress", "Review", "Done"] as const;
export const stages = ["Backlog", ...columns] as const;
export const priorities = ["Urgent", "High", "Medium", "Low"] as const;
const id = z.number().int().positive();
const name = z.string().trim().min(1).max(80);
export const projectInput = z.strictObject({
  name,
  goal: z.string().trim().max(500).default(""),
});
export const project = projectInput.extend({
  id,
  key: z.string(),
  revision: id,
});
const date = z.union([z.literal(""), z.iso.date()]);
export const taskFields = z.strictObject({
  title: z.string().trim().min(1).max(180),
  description: z.string().trim().max(10000),
  stage: z.enum(stages),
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
  revision: id,
});
export const snapshot = z.object({
  permissions: z.record(z.string(), z.array(z.string())),
  projects: z.array(project),
  tasks: z.array(task),
  activity: z.array(
    z.object({
      projectId: id,
      taskId: id.nullable(),
      message: z.string(),
      actor: z.string(),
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
