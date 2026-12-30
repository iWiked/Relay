import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Columns3,
  Bot,
  Archive,
  Trash2,
  CalendarDays,
  GanttChart,
  Ellipsis,
  Inbox,
  LayoutDashboard,
  List,
  Settings2,
  Star,
} from "lucide-react";
import type { Project } from "./model";

export const tabs = [
  ["Summary", LayoutDashboard],
  ["List", List],
  ["Board", Columns3],
  ["Backlog", Inbox],
  ["Timeline", GanttChart],
  ["Calendar", CalendarDays],
  ["Agents", Bot],
  ["Archive", Archive],
  ["Trash", Trash2],
] as const;
type Tab = (typeof tabs)[number][0];
type Anchor = { x: number; y: number; trigger: HTMLButtonElement };

type Props = {
  project: Project;
  current?: boolean;
  home?: boolean;
  starred: boolean;
  star: () => void;
  go: (tab: Tab) => void;
  settings?: () => void;
  children: ReactNode;
};

export function ProjectEntry({
  project,
  current,
  home,
  starred,
  star,
  go,
  settings,
  children,
}: Props) {
  const [anchor, setAnchor] = useState<Anchor>();
  const menu = useRef<HTMLDivElement>(null);
  const options = useRef<HTMLButtonElement>(null);
  function showAtButton(button: HTMLButtonElement) {
    const rect = button.getBoundingClientRect();
    setAnchor({ x: rect.left, y: rect.bottom + 4, trigger: button });
  }
  useLayoutEffect(() => {
    const el = menu.current;
    if (!anchor || !el) return;
    el.style.left =
      Math.max(8, Math.min(anchor.x, window.innerWidth - el.offsetWidth - 8)) +
      "px";
    el.style.top =
      Math.max(
        8,
        Math.min(anchor.y, window.innerHeight - el.offsetHeight - 8),
      ) + "px";
    el.querySelector("button")?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      if (
        event.target instanceof Node &&
        (el?.contains(event.target) || options.current?.contains(event.target))
      )
        return;
      setAnchor(undefined);
    }
    window.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [anchor]);
  function select(action?: () => void) {
    setAnchor(undefined);
    anchor?.trigger.focus({ preventScroll: true });
    action?.();
  }
  return (
    <div
      className={"projectEntry" + (current ? " current" : "")}
      onContextMenu={(e) => {
        e.preventDefault();
        const trigger = e.currentTarget.querySelector("button")!;
        if (!e.clientX && !e.clientY) showAtButton(trigger);
        else setAnchor({ x: e.clientX, y: e.clientY, trigger });
      }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          showAtButton(e.target as HTMLButtonElement);
        }
      }}
    >
      <button
        className="projectLink"
        onClick={() => go(home ? "Summary" : "Board")}
      >
        {children}
      </button>
      <button
        className="icon projectOptions"
        ref={options}
        aria-label="Project options"
        title={"Project options for " + project.name}
        aria-description={project.name}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => (anchor ? select() : showAtButton(e.currentTarget))}
      >
        <Ellipsis />
      </button>
      {anchor &&
        createPortal(
          <div
            className="projectMenu"
            ref={menu}
            role="menu"
            aria-label={project.name}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" || e.key === "Tab") {
                if (e.key === "Escape") e.preventDefault();
                select();
                return;
              }
              const buttons = Array.from(
                e.currentTarget.querySelectorAll("button"),
              );
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next: Record<string, number> = {
                ArrowDown: index + 1,
                ArrowUp: index - 1,
                Home: 0,
                End: buttons.length - 1,
              };
              if (Object.hasOwn(next, e.key)) {
                e.preventDefault();
                buttons[
                  (next[e.key] + buttons.length) % buttons.length
                ].focus();
              }
            }}
          >
            <strong>{project.name}</strong>
            {tabs.map(([name, Icon]) => (
              <button
                key={name}
                role="menuitem"
                tabIndex={-1}
                onClick={() => select(() => go(name))}
              >
                <Icon />
                {name}
              </button>
            ))}
            <hr />
            <button role="menuitem" tabIndex={-1} onClick={() => select(star)}>
              <Star fill={starred ? "#f8ba37" : "none"} />
              {starred ? "Unstar project" : "Star project"}
            </button>
            {settings && (
              <button
                role="menuitem"
                tabIndex={-1}
                onClick={() => select(settings)}
              >
                <Settings2 />
                Project settings
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
