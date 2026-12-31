"use client";

import { useState, type ReactNode } from "react";
import s from "./code-block.module.css";

/** Small shell highlighter: comments, strings, $variables, flags and the first command word. */
function highlight(line: string): ReactNode[] {
  if (/^\s*#/.test(line)) return [<span key="c" className={s.comment}>{line}</span>];
  const out: ReactNode[] = [];
  const re = /("(?:[^"\\]|\\.)*"|'[^']*'|\$\{?\w+\}?|(?<=\s)--?[\w-]+|\\$)/g;
  let last = 0, i = 0, first = true;
  const plain = (t: string) => {
    if (!t) return;
    if (first) {
      const m = /^(\s*)([\w./-]+)(.*)$/.exec(t);
      if (m && m[2]) { first = false; out.push(m[1], <span key={`k${i++}`} className={s.cmd}>{m[2]}</span>, m[3]); return; }
    }
    out.push(t);
  };
  for (const m of line.matchAll(re)) {
    plain(line.slice(last, m.index));
    first = false;
    const t = m[0];
    const cls = t.startsWith("$") ? s.var : t.startsWith("-") ? s.flag : t === "\\" ? s.comment : s.str;
    out.push(<span key={`t${i++}`} className={cls}>{t}</span>);
    last = m.index! + t.length;
  }
  plain(line.slice(last));
  return out;
}

/** `plain` is for a prompt in normal language: no shell colors. */
export function CodeBlock({ code, title = "Terminal", plain }: { code: string; title?: string; plain?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return <figure className={s.block}>
    <figcaption className={s.bar}>
      <span className={s.dots} aria-hidden="true"><i /><i /><i /></span>
      <span className={s.title}>{title}</span>
      <button type="button" className={s.copy} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
    </figcaption>
    <pre className={s.pre}><code>{code.split("\n").map((l, n) => <span key={n} className={s.line}>{plain ? l : highlight(l)}{"\n"}</span>)}</code></pre>
  </figure>;
}
