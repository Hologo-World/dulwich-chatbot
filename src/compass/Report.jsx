import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { selectedLabels } from "./Compass";
import { childLabel } from "./Family";
import {
  ADMISSIONS_URL,
  AGE_CUTOFF,
  EVIDENCE,
  STAGES,
  VISIT_URL,
  YEARS,
} from "./journeyData";
import { loadFamily } from "./storage";
import { useLion } from "../lion/Lion";
import { track } from "../analytics/track";
import "./Report.css";

// ─────────────────────────────────────────────────────────────
// A shareable report for one child: what the family shared, the
// journey, and what they asked the Lion.
// Share, email, copy, or save as PDF via the browser's print dialog.
// ─────────────────────────────────────────────────────────────

const yearLabel = (y) => YEARS.find((x) => x.value === y)?.label;

// Markdown links → their text, for plain-text sharing
const plain = (md = "") =>
  String(md)
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();

const firstSentences = (text, n = 2) =>
  plain(text)
    .split(/(?<=[.!?])\s+/)
    .slice(0, n)
    .join(" ");

function gatherReport(childId, getThread) {
  const family = loadFamily();
  const index = family?.children.findIndex((c) => c.id === childId) ?? -1;
  const child = index >= 0 ? family.children[index] : null;
  if (!child) return null;

  const name = childLabel(child, index);
  const data = child.data || {};
  const ctx = data.ctx || {};

  const journey = (data.journey || []).map((j) => {
    const stage = STAGES.find((s) => s.id === j.stage);
    const item =
      j.kbItem || (j.item ? EVIDENCE.find((e) => e.id === j.item) : null);
    return { stage: stage?.title || j.stage, item, kind: j.kind };
  });

  const thread = getThread(childId);
  const questions = thread
    .filter((m) => m.kind !== "voice" && m.status === "done" && m.question)
    .map((m) => ({ question: m.question, answer: firstSentences(m.answer) }));
  const said = thread
    .filter((m) => m.kind === "voice")
    .flatMap((m) =>
      m.lines.filter((l) => l.role === "user").map((l) => l.text),
    );

  return {
    childId,
    name,
    ctx,
    year: ctx.year != null ? yearLabel(ctx.year) : null,
    age: ctx.age ?? null,
    shared: selectedLabels(ctx),
    journey,
    questions,
    said,
    calls: thread.filter((m) => m.kind === "voice").length,
  };
}

function reportText(r) {
  const lines = [
    `${r.name}'s journey at Dulwich College Beijing`,
    "",
    r.year
      ? `Joining: ${r.year}${r.age != null ? ` (age ${r.age} on ${AGE_CUTOFF})` : ""}`
      : null,
    r.shared.length ? `What we shared: ${r.shared.join(", ")}` : null,
    "",
    "The journey:",
    ...r.journey
      .filter((j) => j.item)
      .map(
        (j) =>
          `- ${j.stage}: ${j.item.title}. ${j.item.summary} (${j.item.source.url})`,
      ),
    "",
    `Arrange a visit: ${VISIT_URL}`,
    `Admissions: ${ADMISSIONS_URL}`,
  ];
  return lines
    .filter((l) => l !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

export default function ReportModal({ childId, onClose }) {
  const { getThread } = useLion();
  const report = useMemo(
    () => gatherReport(childId, getThread),
    [childId, getThread],
  );
  const [toast, setToast] = useState("");

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const notify = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  };

  if (!report) return null;
  const text = reportText(report);
  const title = `${report.name}'s journey at DCB`;

  const share = async () => {
    track("report", { method: "share" });
    if (navigator.share) {
      try {
        await navigator.share({ title, text });
        return;
      } catch {
        /* cancelled: fall back to copying */
      }
    }
    copy();
  };
  const copy = async () => {
    track("report", { method: "copy" });
    try {
      await navigator.clipboard.writeText(text);
      notify("Report copied. Paste it into a message or email.");
    } catch {
      notify("Couldn’t copy. Try Email or Save as PDF instead.");
    }
  };
  const email = () => {
    track("report", { method: "email" });
    const body = text.length > 1800 ? `${text.slice(0, 1800)}…` : text;
    window.location.href = `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  };

  return createPortal(
    <div className="report-backdrop" onClick={onClose}>
      <article
        className="report"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="report__head">
          <div>
            <p className="report__kicker">
              Dulwich College Beijing, illustrative journey
            </p>
            <h2>{title}</h2>
            <p className="report__date">
              Prepared{" "}
              {new Date().toLocaleDateString(undefined, {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </p>
          </div>
          <button
            type="button"
            className="report__close"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="report__actions">
          <button
            type="button"
            className="report__btn report__btn--primary"
            onClick={share}
          >
            Share
          </button>
          <button type="button" className="report__btn" onClick={email}>
            Email
          </button>
          <button type="button" className="report__btn" onClick={copy}>
            Copy text
          </button>
          <button
            type="button"
            className="report__btn"
            onClick={() => {
              track("report", { method: "pdf" });
              window.print();
            }}
          >
            Save as PDF
          </button>
        </div>

        <section className="report__section">
          <h3>What you shared</h3>
          <ul className="report__chips">
            {report.year && (
              <li>
                {report.year}
                {report.age != null ? `, age ${report.age}` : ""}
              </li>
            )}
            {report.shared.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        <section className="report__section">
          <h3>{report.name}’s journey</h3>
          {report.journey.some((j) => j.item) ? (
            <ol className="report__journey">
              {report.journey.map((j, i) =>
                j.item ? (
                  <li key={i}>
                    {j.item.media?.type === "image" && (
                      <img src={j.item.media.url} alt="" loading="lazy" />
                    )}
                    <div>
                      <p className="report__stage">{j.stage}</p>
                      <p className="report__title">{j.item.title}</p>
                      <p>{j.item.summary}</p>
                      <a
                        href={j.item.source.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {j.item.source.label}
                      </a>
                    </div>
                  </li>
                ) : null,
              )}
            </ol>
          ) : (
            <p className="report__muted">
              Build the journey first to see it here.
            </p>
          )}
        </section>

        {(report.questions.length > 0 || report.said.length > 0) && (
          <section className="report__section">
            <h3>What you explored with the Lion</h3>
            <ul className="report__qa">
              {report.questions.map((q, i) => (
                <li key={i}>
                  <p className="report__q">{q.question}</p>
                  <p>{q.answer}</p>
                </li>
              ))}
            </ul>
            {report.calls > 0 && (
              <p className="report__muted">
                Plus {report.calls} voice call{report.calls > 1 ? "s" : ""} with
                the Lion.
              </p>
            )}
          </section>
        )}

        <section className="report__section report__next">
          <h3>Talk to DCB</h3>
          <p>
            When you’re ready, the Admissions team can answer anything this
            report doesn’t.
          </p>
          <div className="report__links">
            <a href={VISIT_URL} target="_blank" rel="noreferrer">
              Arrange a visit
            </a>
            <a href={ADMISSIONS_URL} target="_blank" rel="noreferrer">
              Contact Admissions
            </a>
          </div>
          <p className="report__fine">
            This is an illustrative journey built from DCB’s verified
            information and what you shared. It describes possible
            opportunities, not predictions.
          </p>
        </section>

        {toast && (
          <div className="report__toast" role="status">
            {toast}
          </div>
        )}
      </article>
    </div>,
    document.body, // outside the journey layer, so it prints cleanly
  );
}
