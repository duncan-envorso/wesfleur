"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Field, api, useForm } from "../ui";
import { LinkBox } from "./link-box";

const PILL = { submitted: "warn", open: "info", approved: "ok", declined: "" };
const day = (ts) => (ts ? new Date(ts).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "");

function NewLink({ units, tenants, mail, onMade }) {
  const [open, setOpen] = useState(false);
  const [v, set, setV] = useForm({ name: "", email: "", unit_id: "", tenant_id: "", note: "", send_email: mail });
  const [made, setMade] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function make() {
    setErr(""); setBusy(true);
    try { const r = await api("/api/applications", "POST", v); setMade({ ...r, name: v.name }); onMade(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  if (!open) return <div><button onClick={() => setOpen(true)}>New details link</button></div>;
  if (made) {
    return (
      <section className="card">
        <h2>Link ready for {made.name}</h2>
        <LinkBox url={made.url} emailed={made.emailed} name={made.name} />
        <button className="ghost" onClick={() => { setMade(null); setV({ name: "", email: "", unit_id: "", tenant_id: "", note: "", send_email: mail }); setOpen(false); }}>Done</button>
      </section>
    );
  }
  return (
    <section className="card">
      <h2>New details link</h2>
      <p className="meta">Send this to a new tenant (or an existing one whose details are missing). They fill in their registration or ID number, signatory, contact details, address for notices and surety. Nothing changes in the app until you approve it.</p>
      <div className="form-grid">
        <Field label="Who it's for" name="name" value={v.name} onChange={set} placeholder="e.g. Sipho Dlamini" />
        <Field label="Their email (optional)" name="email" type="email" value={v.email} onChange={set} />
        <Field label="Premises" name="unit_id" value={v.unit_id} onChange={set}>
          <select value={v.unit_id} onChange={(e) => set("unit_id", e.target.value)}>
            <option value="">Not decided</option>
            {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        <Field label="Existing tenant?" name="tenant_id" value={v.tenant_id} onChange={set} hint="Pick one if they're already in the app">
          <select value={v.tenant_id} onChange={(e) => set("tenant_id", e.target.value)}>
            <option value="">No, a new tenant</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.trading_name}</option>)}
          </select>
        </Field>
        <Field label="Message to them (optional)" name="note" type="textarea" value={v.note} onChange={set} wide />
      </div>
      {mail && v.email && <label className="check"><input type="checkbox" checked={v.send_email} onChange={(e) => set("send_email", e.target.checked)} /> Email the link to them</label>}
      {err && <p className="err">{err}</p>}
      <div className="row"><button disabled={busy} onClick={make}>{busy ? "Making…" : "Make link"}</button><button className="ghost" onClick={() => setOpen(false)}>Cancel</button></div>
    </section>
  );
}

export default function DetailsLinks() {
  const [d, setD] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api("/api/applications").then(setD).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (error) return <p className="err">{error}</p>;
  if (!d) return <p className="meta">Loading…</p>;
  return (
    <>
      <p><Link href="/tenants">← All tenants</Link></p>
      <h1>Tenant details links</h1>
      <div className="stack">
        <NewLink units={d.units} tenants={d.tenants} mail={d.mail} onMade={load} />
        <section className="card">
          <h2>Sent</h2>
          {d.applications.length === 0 ? <p className="meta">None yet.</p> : (
            <table className="tight">
              <thead><tr><th>For</th><th>Premises</th><th>Status</th><th>Sent</th><th></th></tr></thead>
              <tbody>
                {d.applications.map((a) => (
                  <tr key={a.id}>
                    <td><Link href={`/tenants/details/${a.id}`}><b>{a.name}</b></Link>{a.tenant_name && <div className="meta">→ {a.tenant_name}</div>}</td>
                    <td>{a.unit_name || <span className="meta">—</span>}</td>
                    <td><span className={`pill ${PILL[a.status] || ""}`}>{a.expired ? "Link expired" : a.status_label}</span></td>
                    <td className="meta nowrap">{day(a.created_at)}</td>
                    <td><Link href={`/tenants/details/${a.id}`}>{a.status === "submitted" ? "Review" : "Open"}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
