import { useEffect, useMemo, useRef, useState } from "react";
import { ListTodo } from "lucide-react";
import { renderMarkdown } from "./markdown";
import { showLocalImages } from "./localImages";
import { openWebLink } from "./webLinks";

/** Read-only view of a Markdown note: title, context line and a comfortable reading column. */
export function DocumentPreview({ folder, notePath, text, context, modified, openTasks, edit }: {
  folder: string;
  notePath: string;
  text: string;
  context: string;
  modified?: number;
  openTasks: number;
  edit: () => void;
}) {
  const article = useRef<HTMLElement>(null);
  const [linkError, setLinkError] = useState("");
  const html = useMemo(() => renderMarkdown(text), [text]);
  useEffect(() => {
    if (!article.current) return;
    return showLocalImages(article.current, folder, notePath);
  }, [html, folder, notePath]);
  const title = notePath.split("/").pop()!.replace(/\.(md|markdown)$/i, "");
  const directory = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
  const changed = modified ? new Date(modified) : null;
  const changedLabel = changed ? (changed.toDateString() === new Date().toDateString()
    ? changed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : changed.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })) : "";

  return <section className="document-preview" aria-label="Document preview" onDoubleClick={(event) => {
    if ((event.target as HTMLElement).closest("a, button")) return;
    edit();
  }}>
    <div className="document-preview-column">
      <p className="document-preview-context">{[context, directory].filter(Boolean).join(" / ")}{changedLabel && ` · changed ${changedLabel}`}</p>
      {!/^\s*(?:---[\s\S]*?\n---\s*\n)?#\s/.test(text) && <h1 className="document-preview-title">{title}</h1>}
      {openTasks > 0 && <p className="document-preview-chip"><ListTodo size={13} aria-hidden="true" /> {openTasks} open {openTasks === 1 ? "task" : "tasks"}</p>}
      <article ref={article} className="markdown-preview document-preview-body" onClickCapture={(event) => openWebLink(event, setLinkError)}
        dangerouslySetInnerHTML={{ __html: html }} />
      {linkError && <p className="link-error" role="alert">{linkError}</p>}
      <p className="document-preview-hint">Double-click or choose Edit to change this note.</p>
    </div>
  </section>;
}
