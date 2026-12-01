"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useCallback, useEffect, useState } from "react";
import { api } from "../../ui";
import { LinkBox } from "../link-box";

const ROWS = [
  ["Tenant is a", "kind_label"], ["Registered / full name", "legal_name"], ["Trading name", "trading_name"],
  ["Registration no.", "reg_no"], ["ID no.", "id_no"], ["VAT no.", "vat_no"], ["Use of premises", "use"],
  ["Signatory", "contact_name"], ["Signatory's role", "contact_capacity"], ["Phone", "phone"], ["Email", "email"],
  ["Address for notices", "address"], ["Surety", "surety_name"], ["Surety ID no.", "surety_id_no"], ["Consent typed by", "consent_name"],
];
const when = (ts) => (ts ? new Date(ts).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

export default function Review({ params }) {
  const { id } = use(params);
  const router = useRouter();
  const [d, setD] = useState(null);
  const [error, setError] = useState("");
  const [target, setTarget] = useState("");
  const [link, setLink] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState("");
  const load = useCallback(() => api(`/api/applications/${id}`).then((x) => {
    setD(x); setTarget(String(x.application.tenant_id || x.suggested || ""));
  }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  async function act(body, after) {
    setErr(""); setBusy(true);
    try { const r = await api(`/api/applications/${id}`, "POST", body); await after?.(r); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  if (error) return <p className="err">{error}</p>;
  if (!d) return <p className="meta">Loading…</p>;
  const a = d.application;
  const ans = { ...(a.answers || {}), kind_label: a.kind_label };
  const twice = (key, fn) => { if (sure === key) { setSure(""); fn(); } else setSure(key); };

  return (
    <>
      <p><Link href="/tenants/details">← Tenant details links</Link></p>
      <div className="row" style={{ alignItems: "baseline" }}>
        <h1>{a.answers?.legal_name || a.name}</h1>
        <span className={`pill ${{ submitted: "warn", open: "info", approved: "ok" }[a.status] || ""}`}>{a.status_label}</span>
      </div>
      <p className="meta" style={{ marginTop: -8 }}>Link for {a.name}{a.email ? ` (${a.email})` : ""}{a.unit_name ? ` · ${a.unit_name}` : ""} · made {when(a.created_at)}{a.created_by ? ` by ${a.created_by}` : ""}</p>

      <div className="stack">
        {a.status === "open" && (
          <section className="card">
            <h2>Waiting for their details</h2>
            <p>The link {a.link_expires && new Date(a.link_expires) < new Date() ? <b>expired on {when(a.link_expires)}</b> : <>works until {when(a.link_expires)}</>}. If they lost it, make a new one (the old link stops working).</p>
            {link ? <LinkBox url={link.url} emailed={link.emailed} name={a.name} /> : (
              <div className="row wrap" style={{ justifyContent: "flex-start", gap: 8 }}>
                <button disabled={busy} onClick={() => act({ action: "new_link" }, setLink)}>New link</button>
                {d.mail && a.email && <button className="ghost" disabled={busy} onClick={() => act({ action: "new_link", send_email: true }, setLink)}>New link and email it</button>}
              </div>
            )}
          </section>
        )}

        {a.answers && (
          <section className="card">
            <h2>What they sent</h2>
            <p className="meta">Received {when(a.submitted_at)}{a.submit_ip ? ` from IP ${a.submit_ip}` : ""}</p>
            <table className="tight">
              <tbody>
                {ROWS.filter(([, k]) => ans[k]).map(([label, k]) => (
                  <tr key={k}><td className="meta nowrap">{label}</td><td style={{ whiteSpace: "pre-wrap" }}>{ans[k]}</td></tr>
                ))}
              </tbody>
            </table>
            {!["individual"].includes(a.answers.kind) && !a.answers.surety_name && <p className="warnbox">No surety offered.</p>}
          </section>
        )}

        {a.status === "submitted" && (
          <section className="card">
            <h2>Approve</h2>
            <p>Approving puts these details on the tenant record, ready for <b>Lease signing → New from template</b>, and adds a note to the tenant&apos;s history.</p>
            <label>Put the details on
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">A new tenant</option>
                {d.tenants.map((t) => <option key={t.id} value={t.id}>{t.trading_name}{String(t.id) === String(d.suggested) ? " (looks like a match)" : ""}</option>)}
              </select>
            </label>
            {target && <p className="meta">Their answers replace what&apos;s on file for this tenant. Anything they left blank stays as it is.</p>}
            {err && <p className="err">{err}</p>}
            <div className="row wrap" style={{ justifyContent: "flex-start", gap: 8, marginTop: 10 }}>
              <button disabled={busy} onClick={() => act({ action: "approve", tenant_id: target || null }, (r) => router.push(`/tenants/${r.tenant_id}`))}>Approve</button>
              <button className="ghost" disabled={busy} onClick={() => act({ action: "new_link" }, setLink)}>Ask them to redo it</button>
              <button className="ghost" disabled={busy} onClick={() => twice("decline", () => act({ action: "decline" }, load))}>{sure === "decline" ? "Tap again to decline" : "Decline"}</button>
            </div>
            {link && <LinkBox url={link.url} emailed={link.emailed} name={a.name} />}
          </section>
        )}

        {a.status === "approved" && a.tenant_id && (
          <section className="card"><p style={{ margin: 0 }}>Approved {when(a.decided_at)}{a.decided_by ? ` by ${a.decided_by}` : ""}. <Link href={`/tenants/${a.tenant_id}`}>Open {a.tenant_name}</Link></p></section>
        )}

        {a.status !== "approved" && (
          <div>
            {err && a.status !== "submitted" && <p className="err">{err}</p>}
            <button className="linkish" disabled={busy} onClick={() => twice("delete", () => act({ action: "delete" }, () => router.push("/tenants/details")))}>
              {sure === "delete" ? "Tap again to delete" : "Delete this entry"}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
