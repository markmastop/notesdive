import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

function matches(root: HTMLElement, query: string): Range[] {
  if (!query) return [];
  const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  let block: Element | null = null;
  let parts: { node: Text; start: number }[] = [];
  let text = "";
  const collect = () => {
    let part = 0;
    for (const match of text.matchAll(expression)) {
      const start = match.index;
      const end = start + match[0].length;
      while (parts[part + 1]?.start <= start) part++;
      const first = parts[part];
      while (parts[part + 1]?.start < end) part++;
      const last = parts[part];
      const range = new Range();
      range.setStart(first.node, start - first.start);
      range.setEnd(last.node, end - last.start);
      ranges.push(range);
    }
  };
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    const node = next as Text;
    if (!node.length || node.parentElement?.closest("[contenteditable=false]")) continue;
    const parent = node.parentElement?.closest("p,h1,h2,h3,h4,h5,h6,td,th,li,pre,blockquote") ?? root;
    if (parent !== block) {
      collect();
      block = parent;
      parts = [];
      text = "";
    }
    parts.push({ node, start: text.length });
    text += node.data;
  }
  collect();
  return ranges;
}

export function NoteFind({ reader, focusRequest, onClose }: {
  reader: RefObject<HTMLElement | null>;
  focusRequest: number;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const active = ranges[index % ranges.length];
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);
  useEffect(() => {
    const panel = reader.current?.querySelector(".editor-panel");
    if (!panel) return;
    const update = () => {
      const root = panel.querySelector<HTMLElement>(".ProseMirror");
      setRanges(root ? matches(root, query) : []);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(panel, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [query, reader]);
  useEffect(() => {
    if (CSS.highlights) {
      const highlight = new Highlight();
      ranges.forEach((range) => highlight.add(range));
      CSS.highlights.set("note-find", highlight);
      if (active) CSS.highlights.set("note-find-active", new Highlight(active));
    }
    const scroll = active?.startContainer.parentElement?.closest<HTMLElement>(".rich-scroll");
    if (active && scroll) {
      const match = active.getBoundingClientRect();
      const viewport = scroll.getBoundingClientRect();
      if (match.top < viewport.top || match.bottom > viewport.bottom) {
        scroll.scrollTop += match.top - viewport.top - viewport.height / 3;
      }
    }
    return () => {
      CSS.highlights?.delete("note-find");
      CSS.highlights?.delete("note-find-active");
    };
  }, [ranges, active]);
  const move = (direction: number) => {
    if (ranges.length) setIndex((current) => (current % ranges.length + direction + ranges.length) % ranges.length);
  };
  return <div className="note-find" role="search" aria-label="Find in note" onKeyDown={(event) => {
    if (event.key === "Escape" || event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") onClose();
      else move(event.shiftKey ? -1 : 1);
    }
  }}>
    <input ref={input} type="search" aria-label="Find in note" placeholder="Find in note" value={query}
      onChange={(event) => { setQuery(event.target.value); setIndex(0); }} />
    <span aria-live="polite">{query && (active ? `${index % ranges.length + 1} / ${ranges.length}` : "No matches")}</span>
    <button className="icon-button" aria-label="Previous match" disabled={!ranges.length} onClick={() => move(-1)}><ChevronUp size={16} /></button>
    <button className="icon-button" aria-label="Next match" disabled={!ranges.length} onClick={() => move(1)}><ChevronDown size={16} /></button>
    <button className="icon-button" aria-label="Close find" onClick={onClose}><X size={16} /></button>
  </div>;
}
