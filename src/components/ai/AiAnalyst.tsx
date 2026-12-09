"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { askGemini, reportGemini, type ChatMessage } from "./api";
import { Markdown } from "./Markdown";
import s from "./ai.module.css";

interface Props {
  /** Builds the data Gemini answers from. Called fresh for every question / report. */
  getData: () => unknown;
  /** Starter questions shown before the first message. */
  suggestions: string[];
  /** Short line under the title, e.g. "Asks about the session on screen". */
  meta: string;
  /** Filename prefix for the downloaded report. */
  reportName: string;
}

/** Gemini-powered chat about the counts, plus a one-click written report. */
export function AiAnalyst({ getData, suggestions, meta, reportName }: Props) {
  const [tab, setTab] = useState<"chat" | "report">("chat");
  return (
    <>
      <div className={s.head}>
        <div>
          <h2>Gemini analyst</h2>
          <span className={s.meta}>{meta}</span>
        </div>
        <div className={s.tabs} role="tablist" aria-label="Gemini analyst">
          <button role="tab" aria-selected={tab === "chat"} className={tab === "chat" ? s.on : ""} onClick={() => setTab("chat")}>Ask</button>
          <button role="tab" aria-selected={tab === "report"} className={tab === "report" ? s.on : ""} onClick={() => setTab("report")}>Report</button>
        </div>
      </div>
      {/* Both stay mounted so switching tabs keeps the conversation and the report. */}
      <div hidden={tab !== "chat"}><Chat getData={getData} suggestions={suggestions} /></div>
      <div hidden={tab !== "report"}><Report getData={getData} reportName={reportName} /></div>
      <p className={s.powered}>Sends only the counts, never video. Powered by Google Gemini.</p>
    </>
  );
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Chat({ getData, suggestions }: { getData: () => unknown; suggestions: string[] }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  const send = async (text: string) => {
    text = text.trim();
    if (!text || busy) return;
    const before = messages;
    const next: ChatMessage[] = [...before, { role: "user", text }];
    setMessages(next);
    setInput("");
    setBusy(true);
    setError(null);
    try {
      const { reply } = await askGemini(getData(), next);
      setMessages([...next, { role: "model", text: reply }]);
    } catch (e) {
      setError(errorText(e));
      setMessages(before); // let the user retry the same question
      setInput(text);
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };

  return (
    <>
      <div className={s.log} ref={logRef} aria-live="polite">
        {messages.length === 0 && (
          <div className={s.chips}>
            {suggestions.map((q) => (
              <button key={q} className={s.chip} disabled={busy} onClick={() => void send(q)}>{q}</button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`${s.msg} ${m.role === "user" ? s.user : s.model}`}>
            {m.role === "model" ? <Markdown text={m.text} className={s.md} /> : m.text}
          </div>
        ))}
        {busy && <div className={`${s.msg} ${s.model} ${s.thinking}`}>Thinking…</div>}
      </div>
      {error && <p className={s.error} role="alert">{error}</p>}
      <form className={s.form} onSubmit={onSubmit}>
        <input
          value={input}
          maxLength={2000}
          placeholder="Ask about the counts…"
          aria-label="Question for Gemini"
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="btn btn-primary btn-sm" disabled={busy || !input.trim()}>Ask</button>
      </form>
      {messages.length > 0 && (
        <button className={s.linkBtn} disabled={busy} onClick={() => { setMessages([]); setError(null); }}>
          New conversation
        </button>
      )}
    </>
  );
}

function Report({ getData, reportName }: { getData: () => unknown; reportName: string }) {
  const [context, setContext] = useState("");
  const [report, setReport] = useState<{ text: string; at: Date } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await reportGemini(getData(), context);
      setReport({ text: r.report, at: new Date() });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([report.text], { type: "text/markdown" }));
    const a = document.createElement("a");
    const stamp = report.at.toISOString().slice(0, 16).replace(/[:T]/g, "-");
    a.href = url;
    a.download = `${reportName}-${stamp}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Couldn't copy. Use Download instead.");
    }
  };

  return (
    <>
      <label className={s.field}>
        What does the camera watch? (optional)
        <input
          value={context}
          maxLength={300}
          placeholder="e.g. mall car park entrance, level −1"
          onChange={(e) => setContext(e.target.value)}
        />
      </label>
      <button className="btn btn-primary" style={{ width: "100%", marginTop: 10 }} disabled={busy} onClick={() => void generate()}>
        {busy ? "Writing report…" : report ? "Write a new report" : "Write report"}
      </button>
      {busy && <p className={s.hint}>This can take up to a minute when Gemini is busy.</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {report && (
        <>
          <Markdown text={report.text} className={`${s.md} ${s.report}`} />
          <div className={s.actions}>
            <button className="btn btn-sm" onClick={download}>Download .md</button>
            <button className="btn btn-sm" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
          </div>
        </>
      )}
    </>
  );
}
