import { useCallback, useEffect, useMemo, useState } from "react";
import { aggregate, MIN_FAMILIES } from "./aggregate";
import { demoEvents } from "./demoData";
import "./admin.css";

// ─────────────────────────────────────────────────────────────
// Compass for schools: what families explore, ask and can't find,
// and the knowledge the Lion answers from.  Lives at #/admin.
// ─────────────────────────────────────────────────────────────

const VIEWS = [
  { id: "overview", label: "Overview" },
  { id: "families", label: "Families" },
  { id: "questions", label: "Questions and gaps" },
  { id: "content", label: "Content and actions" },
  { id: "knowledge", label: "Knowledge base" },
  { id: "settings", label: "Settings", roles: ["Administrator"] },
];
const ROLES = {
  Administrator: "Everything, including team and settings",
  Approver: "Reviews, approves and publishes knowledge",
  Contributor: "Uploads documents for review",
  "Analytics viewer": "Sees insights only",
};
const fmt = (n) => Number(n || 0).toLocaleString();

function useHashView() {
  const read = () =>
    window.location.hash.replace(/^#\/admin\/?/, "").split("?")[0] ||
    "overview";
  const [view, setView] = useState(read);
  useEffect(() => {
    const on = () => setView(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return view;
}

export default function Admin() {
  const view = useHashView();
  const [role, setRole] = useState(
    () => localStorage.getItem("compass-admin-role") || "Administrator",
  );
  const [useDemo, setUseDemo] = useState(
    () => localStorage.getItem("compass-admin-demo") !== "off",
  );
  const [days, setDays] = useState(28);
  const [real, setReal] = useState({ events: [], store: null, error: null });

  useEffect(() => localStorage.setItem("compass-admin-role", role), [role]);
  useEffect(
    () => localStorage.setItem("compass-admin-demo", useDemo ? "on" : "off"),
    [useDemo],
  );

  const load = useCallback(async () => {
    try {
      const key = sessionStorage.getItem("compass-admin-key") || "";
      let r = await fetch("/api/events", {
        headers: key ? { "x-admin-key": key } : {},
      });
      if (r.status === 401) {
        const entered = window.prompt("Admin key for the dashboard");
        if (entered) {
          sessionStorage.setItem("compass-admin-key", entered);
          r = await fetch("/api/events", {
            headers: { "x-admin-key": entered },
          });
        }
      }
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not load events");
      setReal({ events: d.events || [], store: d.store, error: null });
    } catch (err) {
      setReal({ events: [], store: null, error: err.message });
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30000); // new activity every 30 seconds
    return () => clearInterval(t);
  }, [load]);

  const data = useMemo(() => {
    const events = [...(useDemo ? demoEvents() : []), ...real.events];
    return aggregate(events, { days });
  }, [useDemo, real.events, days]);

  const allowed = VIEWS.filter((v) => !v.roles || v.roles.includes(role));
  const current = allowed.find((v) => v.id === view) ? view : "overview";

  return (
    <div className="adm">
      <aside className="adm-side">
        <a className="adm-brand" href="#/admin">
          <span className="adm-brand__mark" aria-hidden="true">
            🦁
          </span>
          <span>
            <strong>Compass</strong>
            <small>Dulwich College Beijing</small>
          </span>
        </a>
        <nav aria-label="Dashboard">
          {allowed.map((v) => (
            <a
              key={v.id}
              href={`#/admin/${v.id}`}
              className={`adm-nav${current === v.id ? " adm-nav--on" : ""}`}
              aria-current={current === v.id ? "page" : undefined}
            >
              {v.label}
              {v.id === "questions" && data.gapTopics.length > 0 && (
                <span className="adm-nav__count">{data.gapTopics.length}</span>
              )}
            </a>
          ))}
        </nav>
        <div className="adm-side__foot">
          <label className="adm-field">
            <span>Viewing as</span>
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {Object.keys(ROLES).map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
            <small>{ROLES[role]}</small>
          </label>
          <a className="adm-back" href="#/">
            Back to Compass
          </a>
        </div>
      </aside>

      <main className="adm-main">
        <div className="adm-bar">
          <div className="adm-range" role="group" aria-label="Period">
            {[7, 28, 56].map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
              >
                {d === 7 ? "This week" : `${d / 7} weeks`}
              </button>
            ))}
          </div>
          <label className="adm-demo">
            <input
              type="checkbox"
              checked={useDemo}
              onChange={(e) => setUseDemo(e.target.checked)}
            />
            <span>Include demo data</span>
          </label>
          <span className="adm-live" title={real.error || ""}>
            {real.error
              ? "Live activity unavailable"
              : `${fmt(real.events.length)} live events (${
                  {
                    mysql: "MySQL",
                    upstash: "hosted storage",
                    file: "stored on this computer",
                  }[real.store] || "live"
                })`}
          </span>
        </div>
        {useDemo && (
          <p className="adm-demo-note">
            Showing demo activity alongside live activity. Switch off “Include
            demo data” to see only real families.
          </p>
        )}

        {current === "overview" && <Overview data={data} days={days} />}
        {current === "families" && <Families data={data} />}
        {current === "questions" && <Questions data={data} role={role} />}
        {current === "content" && <Content data={data} />}
        {current === "knowledge" && <Knowledge role={role} />}
        {current === "settings" && <Settings />}
      </main>
    </div>
  );
}

// ── Overview ─────────────────────────────────────────────────
function Overview({ data, days }) {
  const t = data.totals;
  return (
    <>
      <header className="adm-head">
        <h1>
          What Compass learned{" "}
          {days === 7 ? "this week" : `in the last ${days / 7} weeks`}
        </h1>
      </header>
      {data.insights.length ? (
        <ol className="adm-insights">
          {data.insights.slice(0, 5).map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ol>
      ) : (
        <p className="adm-insights-empty">
          Findings appear once at least {MIN_FAMILIES} families have used
          Compass in this period. So far: {fmt(data.totals.families)}{" "}
          {data.totals.families === 1 ? "family" : "families"}. Tick “Include
          demo data” to see what they’ll look like.
        </p>
      )}

      <dl className="adm-kpis">
        <Kpi label="Families" value={t.families} />
        <Kpi label="Journeys built" value={t.journeys} />
        <Kpi label="Questions to the Lion" value={t.questions} />
        <Kpi
          label="Voice calls"
          value={t.voiceCalls}
          note={t.avgCallMinutes ? `${t.avgCallMinutes} min average` : null}
        />
        <Kpi label="Calls booked" value={t.meetings} />
        <Kpi label="Contacted Admissions" value={t.ctaClicks} />
      </dl>

      <section className="adm-section">
        <h2>Families and questions each week</h2>
        <TrendChart data={data.trend} />
      </section>

      <section className="adm-section">
        <h2>How families engage</h2>
        <p className="adm-sub">
          Out of everyone who visited Compass in this period.
        </p>
        <BarList items={data.funnel} max={data.funnel[0]?.value} showShare />
      </section>
    </>
  );
}

function Kpi({ label, value, note }) {
  return (
    <div className="adm-kpi">
      <dt>{label}</dt>
      <dd>{fmt(value)}</dd>
      {note && <dd className="adm-kpi__note">{note}</dd>}
    </div>
  );
}

// ── Families ─────────────────────────────────────────────────
function Families({ data }) {
  const sections = ["DUCKS", "Junior School", "Senior School"].filter(
    (s) => data.bySection[s],
  );
  return (
    <>
      <header className="adm-head">
        <h1>Families</h1>
        <p className="adm-sub">
          What parents tell Compass about their children. No names are stored.
        </p>
      </header>
      <div className="adm-grid">
        <section className="adm-section">
          <h2>Interests</h2>
          <BarList items={data.interests.slice(0, 10)} />
        </section>
        <section className="adm-section">
          <h2>What parents want school to help with</h2>
          <BarList items={data.priorities.slice(0, 8)} tone="jade" />
        </section>
        <section className="adm-section">
          <h2>School section</h2>
          <BarList items={data.sections} />
        </section>
        <section className="adm-section">
          <h2>Languages at home</h2>
          <BarList items={data.languages.slice(0, 6)} />
        </section>
      </div>
      <section className="adm-section">
        <h2>Top interests in each section</h2>
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Section</th>
                <th scope="col">Families</th>
                <th scope="col">Most chosen interests</th>
              </tr>
            </thead>
            <tbody>
              {sections.map((s) => {
                const d = data.bySection[s];
                const top = [...d.interests.entries()]
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 4);
                return (
                  <tr key={s}>
                    <th scope="row">{s}</th>
                    <td>{fmt(d.total)}</td>
                    <td>
                      {top.map(([i, n]) => (
                        <span key={i} className="adm-tag">
                          {i} <b>{Math.round((n / d.total) * 100)}%</b>
                        </span>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ── Questions and gaps ───────────────────────────────────────
function Questions({ data, role }) {
  const [covered, setCovered] = useState(() =>
    JSON.parse(localStorage.getItem("compass-admin-covered") || "[]"),
  );
  useEffect(
    () =>
      localStorage.setItem("compass-admin-covered", JSON.stringify(covered)),
    [covered],
  );
  const canAdd = role !== "Analytics viewer";
  const open = data.gapTopics.filter((g) => !covered.includes(g.topic));

  return (
    <>
      <header className="adm-head">
        <h1>Questions and gaps</h1>
        <p className="adm-sub">
          What families ask the Lion, and what it couldn’t answer from verified
          information.
        </p>
      </header>

      <section className="adm-section adm-section--alert">
        <h2>Knowledge gaps to close ({open.length})</h2>
        <p className="adm-sub">
          Each one is a question families asked that the Lion had no verified
          answer for. Adding the information closes the gap for every future
          family.
        </p>
        {open.length === 0 ? (
          <p className="adm-empty">No open gaps in this period.</p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">Families asked about</th>
                  <th scope="col">Times</th>
                  <th scope="col">Where</th>
                  <th scope="col">Last asked</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {open.map((g) => (
                  <tr key={g.topic}>
                    <th scope="row">
                      {g.topic.charAt(0).toUpperCase() + g.topic.slice(1)}
                      {g.question && (
                        <small className="adm-quote">“{g.question}”</small>
                      )}
                    </th>
                    <td>{g.count}</td>
                    <td>
                      {g.sources
                        .map(
                          (s) =>
                            ({
                              chat: "Chat",
                              voice: "Voice",
                              journey: "Journey",
                            })[s] || s,
                        )
                        .join(", ")}
                    </td>
                    <td>
                      {new Date(g.last).toLocaleDateString(undefined, {
                        day: "numeric",
                        month: "short",
                      })}
                    </td>
                    <td className="adm-actions">
                      {canAdd && (
                        <a
                          className="adm-btn adm-btn--small"
                          href={`#/admin/knowledge?gap=${encodeURIComponent(g.topic)}`}
                        >
                          Add information
                        </a>
                      )}
                      <button
                        type="button"
                        className="adm-link"
                        onClick={() => setCovered((c) => [...c, g.topic])}
                      >
                        Mark as covered
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="adm-grid">
        <section className="adm-section">
          <h2>Question topics</h2>
          <BarList items={data.topics.slice(0, 10)} />
        </section>
        <section className="adm-section">
          <h2>Most asked</h2>
          <ol className="adm-questions">
            {data.topQuestions.map((q) => (
              <li key={q.label}>
                <span>{q.label}</span>
                <b>{q.value}</b>
              </li>
            ))}
          </ol>
          <p className="adm-sub">
            Asked by voice in{" "}
            {data.channels.find((c) => c.label === "Voice")?.value || 0} of{" "}
            {fmt(data.totals.questions)} questions.
          </p>
        </section>
      </div>
    </>
  );
}

// ── Content and actions ──────────────────────────────────────
function Content({ data }) {
  return (
    <>
      <header className="adm-head">
        <h1>Content and actions</h1>
        <p className="adm-sub">
          Which parts of the journey families open, and what they do next.
        </p>
      </header>
      <div className="adm-grid">
        <section className="adm-section">
          <h2>Most opened journey cards</h2>
          <BarList items={data.cards} />
        </section>
        <section className="adm-section">
          <h2>Next steps families took</h2>
          <BarList
            items={[
              ...data.ctas,
              { label: "Booked a video call", value: data.totals.meetings },
              {
                label: "Shared or saved a journey report",
                value: data.totals.reports,
              },
            ].sort((a, b) => b.value - a.value)}
            tone="jade"
          />
        </section>
        <section className="adm-section">
          <h2>Photos and the campus tour</h2>
          <BarList
            items={[
              { label: "Photos opened", value: data.media.photos },
              { label: "Campus tour opened", value: data.media.tours },
            ]}
          />
        </section>
        <section className="adm-section">
          <h2>How reports were shared</h2>
          <BarList
            items={data.reports.map((r) => ({
              label:
                {
                  share: "Share",
                  pdf: "Saved as PDF",
                  email: "Email",
                  copy: "Copied",
                }[r.label] || r.label,
              value: r.value,
            }))}
          />
        </section>
      </div>
    </>
  );
}

// ── Knowledge base ───────────────────────────────────────────
const STATUS = {
  in_review: "In review",
  approved: "Approved",
  published: "Published",
  rejected: "Sent back",
  withdrawn: "Withdrawn",
};

function Knowledge({ role }) {
  const [kb, setKb] = useState({ documents: [], workflow: [], builtAt: null });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("");
  const gap = new URLSearchParams(window.location.hash.split("?")[1] || "").get(
    "gap",
  );
  const canUpload = role === "Contributor" || role === "Administrator";
  const canApprove = role === "Approver" || role === "Administrator";

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/kb");
      const d = await r.json();
      if (r.ok) setKb(d);
      else setMessage(d.error || "Could not load the knowledge base.");
    } catch {
      setMessage("Could not reach the knowledge base.");
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const upload = async (file) => {
    if (!file) return;
    setBusy(`Reading and tagging “${file.name}”…`);
    setMessage("");
    try {
      const base64 = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).split(",")[1]);
        fr.onerror = reject;
        fr.readAsDataURL(file);
      });
      const r = await fetch("/api/kb-upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          contentBase64: base64,
          by: role,
        }),
      });
      const d = await r.json();
      setMessage(r.ok ? `“${d.item.title}” is ready for review.` : d.error);
      await load();
    } catch {
      setMessage("The file couldn’t be uploaded.");
    } finally {
      setBusy("");
    }
  };

  const act = async (item, action) => {
    const note =
      action === "reject"
        ? window.prompt("What needs changing? (shown to the contributor)") || ""
        : "";
    setBusy(
      `${action === "publish" ? "Publishing" : "Updating"} “${item.title}”…`,
    );
    try {
      const r = await fetch("/api/kb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: item.id, role, by: role, note }),
      });
      const d = await r.json();
      setMessage(
        r.ok
          ? {
              approve: `Approved “${item.title}”.`,
              reject: `Sent “${item.title}” back.`,
              publish: `Published “${item.title}”. The Lion can use it now.`,
              withdraw: `Withdrew “${item.title}” from the Lion.`,
            }[action]
          : d.error,
      );
      await load();
    } finally {
      setBusy("");
    }
  };

  const queue = kb.workflow.filter(
    (i) => i.status !== "published" && i.status !== "withdrawn",
  );
  const recent = kb.workflow.filter(
    (i) => i.status === "published" || i.status === "withdrawn",
  );
  const docs = kb.documents.filter((d) =>
    d.title.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <>
      <header className="adm-head">
        <h1>Knowledge base</h1>
        <p className="adm-sub">
          The verified information the Lion answers from. New content is tagged
          automatically, reviewed, and only used once an approver publishes it.
        </p>
      </header>

      <ol className="adm-steps" aria-label="How content is added">
        <li>Upload</li>
        <li>Tagged by AI</li>
        <li>Reviewed</li>
        <li>Approved</li>
        <li>Published to the Lion</li>
      </ol>

      {(busy || message) && (
        <p className="adm-toast" role="status">
          {busy || message}
        </p>
      )}

      {canUpload && (
        <section className="adm-section">
          <h2>Add information</h2>
          {gap && (
            <p className="adm-sub">
              Families asked about <b>{gap}</b>. Upload a document that answers
              it.
            </p>
          )}
          <label
            className="adm-drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              upload(e.dataTransfer.files[0]);
            }}
          >
            <input
              type="file"
              accept=".pdf,.docx,.md,.txt,.html"
              onChange={(e) => upload(e.target.files[0])}
            />
            <strong>Drop a document here, or choose a file</strong>
            <small>
              PDF, Word, Markdown, text or HTML. It won’t be used until it’s
              approved.
            </small>
          </label>
        </section>
      )}

      <section className="adm-section">
        <h2>Waiting for review ({queue.length})</h2>
        {queue.length === 0 ? (
          <p className="adm-empty">
            Nothing waiting.{" "}
            {canUpload ? "Uploaded documents appear here for an approver." : ""}
          </p>
        ) : (
          <ul className="adm-reviews">
            {queue.map((i) => (
              <li key={i.id} className="adm-review">
                <div className="adm-review__head">
                  <strong>{i.title}</strong>
                  <span className={`adm-status adm-status--${i.status}`}>
                    {STATUS[i.status]}
                  </span>
                </div>
                <p className="adm-sub">
                  Uploaded by {i.uploadedBy},{" "}
                  {new Date(i.uploadedAt).toLocaleDateString()}
                </p>
                {i.tags ? (
                  <>
                    <p>{i.tags.summary}</p>
                    <p className="adm-tags">
                      <span className="adm-tag">{i.tags.section}</span>
                      <span className="adm-tag">{i.tags.contentType}</span>
                      {(i.tags.topics || []).map((t) => (
                        <span key={t} className="adm-tag adm-tag--soft">
                          {t}
                        </span>
                      ))}
                      {(i.tags.journeyStages || []).map((t) => (
                        <span key={t} className="adm-tag adm-tag--stage">
                          {t}
                        </span>
                      ))}
                    </p>
                    {i.tags.warnings?.length > 0 && (
                      <div className="adm-warn">
                        <strong>Check before approving</strong>
                        <ul>
                          {i.tags.warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="adm-sub">
                    Not tagged automatically (no AI key on the server).
                  </p>
                )}
                {i.history?.at(-1)?.note && (
                  <p className="adm-sub">Note: {i.history.at(-1).note}</p>
                )}
                {canApprove && (
                  <div className="adm-actions">
                    {i.status === "in_review" && (
                      <>
                        <button
                          type="button"
                          className="adm-btn"
                          onClick={() => act(i, "approve")}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          className="adm-link"
                          onClick={() => act(i, "reject")}
                        >
                          Send back
                        </button>
                      </>
                    )}
                    {i.status === "approved" && (
                      <button
                        type="button"
                        className="adm-btn adm-btn--primary"
                        onClick={() => act(i, "publish")}
                      >
                        Publish to the Lion
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {recent.length > 0 && (
        <section className="adm-section">
          <h2>Recently published</h2>
          <ul className="adm-recent">
            {recent.map((i) => (
              <li key={i.id}>
                <span>{i.title}</span>
                <span className={`adm-status adm-status--${i.status}`}>
                  {STATUS[i.status]}
                </span>
                <small>{i.history?.at(-1)?.action}</small>
                {canApprove && i.status === "published" && (
                  <button
                    type="button"
                    className="adm-link"
                    onClick={() => act(i, "withdraw")}
                  >
                    Withdraw
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="adm-section">
        <div className="adm-section__head">
          <h2>In the Lion’s knowledge ({fmt(kb.documents.length)} sources)</h2>
          <input
            className="adm-search"
            type="search"
            placeholder="Find a document or page"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Find a document or page"
          />
        </div>
        {kb.builtAt && (
          <p className="adm-sub">
            Last updated {new Date(kb.builtAt).toLocaleString()}.
          </p>
        )}
        <div className="adm-table-wrap adm-table-wrap--tall">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Type</th>
                <th scope="col">Passages</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.url || d.source + d.title}>
                  <th scope="row">
                    {d.url ? (
                      <a href={d.url} target="_blank" rel="noreferrer">
                        {d.title}
                      </a>
                    ) : (
                      d.title
                    )}
                  </th>
                  <td>{d.kind}</td>
                  <td>{d.passages}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ── Settings (team, phone answering, integrations) ───────────
function Settings() {
  const [agentic, setAgentic] = useState(
    () => localStorage.getItem("compass-admin-agentic") === "on",
  );
  useEffect(
    () => localStorage.setItem("compass-admin-agentic", agentic ? "on" : "off"),
    [agentic],
  );
  const team = [
    ["Admissions Director", "Administrator"],
    ["Head of College", "Approver"],
    ["Head of Junior School", "Approver"],
    ["Marketing Manager", "Contributor"],
    ["Admissions Officer", "Contributor"],
    ["Leadership team", "Analytics viewer"],
  ];
  return (
    <>
      <header className="adm-head">
        <h1>Settings</h1>
        <p className="adm-sub">
          Who can do what, how the Lion answers the phone, and where enquiries
          go.
        </p>
      </header>

      <section className="adm-section">
        <h2>Team</h2>
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Role</th>
                <th scope="col">Can</th>
              </tr>
            </thead>
            <tbody>
              {team.map(([who, r]) => (
                <tr key={who}>
                  <th scope="row">{who}</th>
                  <td>
                    <span className="adm-tag">{r}</span>
                  </td>
                  <td>{ROLES[r]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="adm-section">
        <h2>Phone answering</h2>
        <label className="adm-switch">
          <input
            type="checkbox"
            checked={agentic}
            onChange={(e) => setAgentic(e.target.checked)}
          />
          <span>
            <strong>Let the Lion answer the Admissions phone line</strong>
            <small>
              {agentic
                ? "On: the Lion answers, records the enquiry and adds it to the callback queue."
                : "Off: calls ring the Admissions team as usual."}
            </small>
          </span>
        </label>
        <p className="adm-sub">
          Pilot feature. Callers hear a recording notice first, and every call
          can be reviewed here.
        </p>
      </section>

      <section className="adm-section">
        <h2>Where enquiries go</h2>
        <ul className="adm-integrations">
          <li>
            <strong>Google Calendar and Meet</strong>
            <span className="adm-status adm-status--published">Connected</span>
            <small>
              Video calls booked by the Lion go to the Admissions calendar.
            </small>
          </li>
          <li>
            <strong>Admissions email</strong>
            <span className="adm-status adm-status--in_review">Next</span>
            <small>Enquiries that need a person are emailed to the team.</small>
          </li>
          <li>
            <strong>OpenApply</strong>
            <span className="adm-status">Not connected</span>
            <small>Send enquiries to DCB’s admissions system.</small>
          </li>
          <li>
            <strong>HubSpot or Salesforce</strong>
            <span className="adm-status">Not connected</span>
            <small>
              Add families to the CRM with their interests and priorities.
            </small>
          </li>
        </ul>
      </section>
    </>
  );
}

// ── Charts ───────────────────────────────────────────────────
function BarList({ items = [], max, tone = "ink", showShare = false }) {
  const top = max ?? Math.max(1, ...items.map((i) => i.value));
  if (!items.length)
    return <p className="adm-empty">No activity yet in this period.</p>;
  return (
    <ul className={`adm-bars adm-bars--${tone}`}>
      {items.map((i) => (
        <li key={i.label}>
          <span className="adm-bars__label">{i.label}</span>
          <span className="adm-bars__track" aria-hidden="true">
            <span style={{ width: `${Math.max(2, (i.value / top) * 100)}%` }} />
          </span>
          <span className="adm-bars__value">
            {fmt(i.value)}
            {showShare && top ? (
              <small> {Math.round((i.value / top) * 100)}%</small>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function TrendChart({ data }) {
  const W = 720;
  const H = 220;
  const pad = { l: 36, r: 12, t: 12, b: 28 };
  const max = Math.max(1, ...data.flatMap((d) => [d.families, d.questions]));
  const x = (i) =>
    pad.l + (i * (W - pad.l - pad.r)) / Math.max(1, data.length - 1);
  const y = (v) => H - pad.b - (v / max) * (H - pad.t - pad.b);
  const line = (k) =>
    data.map((d, i) => `${i ? "L" : "M"}${x(i)},${y(d[k])}`).join(" ");
  const ticks = [0, Math.round(max / 2), max];
  return (
    <figure className="adm-trend">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Families and questions each week"
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={y(t)}
              y2={y(t)}
              className="adm-trend__grid"
            />
            <text
              x={pad.l - 8}
              y={y(t) + 4}
              textAnchor="end"
              className="adm-trend__axis"
            >
              {t}
            </text>
          </g>
        ))}
        {data.map((d, i) => (
          <text
            key={d.label}
            x={x(i)}
            y={H - 8}
            textAnchor="middle"
            className="adm-trend__axis"
          >
            {d.label}
          </text>
        ))}
        <path d={line("questions")} className="adm-trend__q" />
        <path d={line("families")} className="adm-trend__f" />
        {data.map((d, i) => (
          <circle
            key={i}
            cx={x(i)}
            cy={y(d.families)}
            r="3.5"
            className="adm-trend__dot"
          />
        ))}
      </svg>
      <figcaption>
        <span className="adm-key adm-key--f">Families</span>
        <span className="adm-key adm-key--q">Questions</span>
      </figcaption>
      <table className="sr-only">
        <caption>Families and questions each week</caption>
        <tbody>
          {data.map((d) => (
            <tr key={d.label}>
              <th>{d.label}</th>
              <td>{d.families} families</td>
              <td>{d.questions} questions</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
