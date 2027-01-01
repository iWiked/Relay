import {
  useSyncExternalStore,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import {
  Orbit,
  Globe,
  Shapes,
  Box,
  UserRound,
  X,
  Circle,
  CircleDashed,
  CircleCheck,
  CircleDot,
  Clock3,
  ChevronsUp,
  ChevronUp,
  Equal,
  ChevronDown,
} from "lucide-react";
import { priorities, stages, type Task, type Stage } from "./model";

export function ProjectIcon({ id }: { id: number }) {
  const Icon = [Box, Orbit, Globe, Shapes][id % 4];
  return (
    <span className={"projectIcon p" + (id % 4)}>
      <Icon />
    </span>
  );
}
export function Avatar({ name }: { name: string }) {
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((n) => n.charAt(0))
    .join("")
    .toUpperCase();
  const tone = !name || name === "You" ? 0 : 1 + (name.charCodeAt(0) % 5);
  return (
    <span className={"avatar a" + tone} title={name || "Unassigned"}>
      {initials || <UserRound />}
    </span>
  );
}
export function stageColor(stage: string) {
  const index = (stages as readonly string[]).indexOf(stage);
  return index < 0 ? 2 : index;
}
export function Status({ stage }: { stage: Stage }) {
  const index = (stages as readonly string[]).indexOf(stage);
  const Icon =
    [CircleDashed, Circle, Clock3, CircleDot, CircleCheck][index] ?? CircleDot;
  return (
    <span className="status">
      <Icon className={"s" + stageColor(stage)} />
      {stage}
    </span>
  );
}
export function Priority({
  value,
  compact = false,
}: {
  value: Task["priority"];
  compact?: boolean;
}) {
  const idx = priorities.indexOf(value);
  const Icon = [ChevronsUp, ChevronUp, Equal, ChevronDown][idx];
  return (
    <span
      className="inline"
      title={value + " priority"}
      aria-label={value + " priority"}
    >
      <Icon className={"priority pr" + idx} />
      {!compact && value}
    </span>
  );
}
export function Tag({ text }: { text: string }) {
  const index = [
    "Design",
    "Frontend",
    "Backend",
    "Content",
    "QA",
    "DevOps",
  ].indexOf(text);
  return <span className={"tag tag" + index}>{text}</span>;
}
export function shortDate(date: string) {
  return date
    ? new Date(date + "T12:00:00").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      })
    : "—";
}
function listenForVisibility(update: () => void) {
  document.addEventListener("visibilitychange", update);
  return () => document.removeEventListener("visibilitychange", update);
}
export function usePageVisible() {
  return useSyncExternalStore(listenForVisibility, () => !document.hidden);
}

export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close?: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      className={wide ? "wide" : ""}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close?.();
      }}
    >
      <div className="modalTitle">
        <strong>{title}</strong>
        {close && (
          <button className="icon" onClick={close} aria-label="Close">
            <X />
          </button>
        )}
      </div>
      {children}
    </dialog>
  );
}
