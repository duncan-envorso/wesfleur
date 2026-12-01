"use client";
import { use, useEffect, useState } from "react";

async function call(token, body) {
  const r = await fetch(`/api/apply/${token}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Something went wrong");
  return j;
}

function Shell({ children }) {
  return (
    <div className="sign-wrap">
      <header className="sign-head"><span className="brand-mark">W</span><div><b>Westfleur Centre</b><div className="meta">Your details for the lease</div></div></header>
      {children}
      <p className="meta sign-foot">Westfleur Centre (Pty) Ltd · 25 Wesfleur Circle, Atlantis</p>
    </div>
  );
}

function F({ label, name, v, set, type = "text", hint, wide, req, auto }) {
  return (
    <label className={wide ? "wide" : ""}>
      {label}{req && " *"}
      {type === "textarea"
        ? <textarea rows={3} value={v[name] || ""} onChange={(e) => set(name, e.target.value)} />
        : <input type={type} autoComplete={auto} value={v[name] || ""} onChange={(e) => set(name, e.target.value)} />}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export default function Apply({ params }) {
  const { token } = use(params);
  const [d, setD] = useState(null);
  const [fatal, setFatal] = useState("");
  const [v, setV] = useState({});
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const set = (k, val) => setV((o) => ({ ...o, [k]: val }));

  useEffect(() => {
    call(token).then((x) => { setD(x); setV(x.answers || {}); }).catch((e) => setFatal(e.message));
  }, [token]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await call(token, { answers: v, consent }); setDone(true); window.scrollTo(0, 0); }
    catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  if (fatal) return <Shell><div className="card"><h2>Can&apos;t open this link</h2><p>{fatal}</p></div></Shell>;
  if (!d) return <Shell><p className="meta">Loading…</p></Shell>;
  if (done || d.status !== "open") {
    return <Shell><div className="card"><h2>Thank you, we have your details</h2>
      <p>Westfleur Centre will check them and prepare your lease{d.unit ? ` for ${d.unit}` : ""}. We&apos;ll be in touch to sign it.</p>
      <p className="meta">Need to change something? Contact Westfleur Centre.</p></div></Shell>;
  }

  const k = v.kind;
  const person = k === "individual";
  const regLabel = { company: "Company registration number", cc: "CC registration number", trust: "Trust (Master's) reference number", partnership: "Partnership registration number (if any)" }[k];
  const surety = k && !person;

  return (
    <Shell>
      <section className="card">
        <h2>Hi {d.name.split(" ")[0]}</h2>
        <p>Please give us the details we need to prepare your lease{d.unit ? <> for <b>{d.unit}</b></> : ""}. It takes about five minutes. Fields marked * are required.</p>
        {d.note && <p style={{ whiteSpace: "pre-wrap" }}>{d.note}</p>}
      </section>
      <form className="stack" onSubmit={submit}>
        <section className="card">
          <h2>1. Who is renting the premises?</h2>
          <div className="form-grid">
            <label className="wide">The tenant is a *
              <select value={k || ""} onChange={(e) => set("kind", e.target.value)}>
                <option value="">Choose…</option>
                {d.kinds.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </select>
            </label>
            {k && <>
              <F label={person ? "Your full name" : "Registered name"} name="legal_name" v={v} set={set} req wide
                hint={person ? "As it appears on your ID" : "Exactly as registered, e.g. ABC Trading (Pty) Ltd"} />
              <F label="Trading name" name="trading_name" v={v} set={set} hint="The name on your shop sign, if different" />
              {person
                ? <F label="ID or passport number" name="id_no" v={v} set={set} req />
                : <F label={regLabel} name="reg_no" v={v} set={set} req={k !== "partnership"} />}
              <F label="VAT number" name="vat_no" v={v} set={set} hint="Only if registered for VAT" />
              <F label="What will you use the premises for?" name="use" v={v} set={set} wide />
            </>}
          </div>
        </section>

        {k && <section className="card">
          <h2>2. Who will sign, and how do we reach you?</h2>
          <div className="form-grid">
            <F label="Name of the person signing the lease" name="contact_name" v={v} set={set} req auto="name" />
            {!person && <F label="Their role" name="contact_capacity" v={v} set={set} hint="e.g. Director, Member, Trustee" />}
            <F label="Phone" name="phone" type="tel" v={v} set={set} req auto="tel" />
            <F label="Email" name="email" type="email" v={v} set={set} req auto="email" />
            <F label="Address for legal notices" name="address" type="textarea" v={v} set={set} req wide
              hint="A physical street address where you'll accept notices and court papers (your domicilium). It can be the shop." />
          </div>
        </section>}

        {surety && <section className="card">
          <h2>3. Surety</h2>
          <p className="meta">Westfleur Centre may ask a director, member or trustee to stand surety for the lease. If someone will, give their details here.</p>
          <div className="form-grid">
            <F label="Surety's full name" name="surety_name" v={v} set={set} />
            <F label="Surety's ID number" name="surety_id_no" v={v} set={set} />
          </div>
        </section>}

        {k && <section className="card">
          <h2>{surety ? "4" : "3"}. Your information</h2>
          <p className="meta">Westfleur Centre (Pty) Ltd will use these details only to prepare and manage your lease, invoice you and contact you about the premises, as allowed by the Protection of Personal Information Act (POPIA). We keep them securely for as long as the law requires and don&apos;t share them except where needed for the lease or by law. You can ask to see or correct them at any time.</p>
          <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> I agree, and the details I&apos;ve given are correct.</label>
          <div className="form-grid" style={{ marginTop: 10 }}>
            <F label="Type your full name to confirm" name="consent_name" v={v} set={set} req />
          </div>
          {err && <p className="err" role="alert">{err}</p>}
          <div className="row" style={{ marginTop: 12 }}><button disabled={busy}>{busy ? "Sending…" : "Send my details"}</button></div>
        </section>}
      </form>
    </Shell>
  );
}
