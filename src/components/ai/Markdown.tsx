import type { ReactNode } from "react";

/** **bold**, *italic* and `code` inside one line. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<strong key={m.index}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) out.push(<code key={m.index}>{t.slice(1, -1)}</code>);
    else out.push(<em key={m.index}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Tiny Markdown renderer for Gemini's answers (headings, lists, paragraphs,
 * emphasis). It builds React elements, never raw HTML, so model output can't
 * inject markup into the page.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  const state: { list: { ordered: boolean; items: string[] } | null; para: string[] } = { list: null, para: [] };

  const flushPara = () => {
    if (state.para.length) blocks.push(<p key={blocks.length}>{inline(state.para.join(" "))}</p>);
    state.para = [];
  };
  const flushList = () => {
    const list = state.list;
    if (list) {
      const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
      blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    }
    state.list = null;
  };

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!line) {
      flushPara();
      flushList();
    } else if (heading) {
      flushPara();
      flushList();
      blocks.push(heading[1].length === 1
        ? <h3 key={blocks.length}>{inline(heading[2])}</h3>
        : <h4 key={blocks.length}>{inline(heading[2])}</h4>);
    } else if (bullet || numbered) {
      flushPara();
      const ordered = !bullet;
      if (state.list && state.list.ordered !== ordered) flushList();
      state.list ??= { ordered, items: [] };
      state.list.items.push((bullet ?? numbered)![1]);
    } else {
      flushList();
      state.para.push(line);
    }
  }
  flushPara();
  flushList();
  return <div className={className}>{blocks}</div>;
}
