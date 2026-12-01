"use client";
import { useState } from "react";

export function LinkBox({ url, emailed, name }) {
  const [copied, setCopied] = useState(false);
  const wa = `https://wa.me/?text=${encodeURIComponent(`Hi ${name ? name.split(" ")[0] : ""}, please fill in your details for the Westfleur Centre lease here: ${url}`)}`;
  return (
    <div className="subcard">
      <p style={{ marginTop: 0 }}><b>{emailed ? "Emailed to them. " : ""}Their private link</b> (works for 30 days):</p>
      <input readOnly value={url} onFocus={(e) => e.target.select()} style={{ width: "100%" }} />
      <div className="row wrap" style={{ justifyContent: "flex-start", gap: 8, marginTop: 8 }}>
        <button type="button" onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true))}>{copied ? "Copied" : "Copy link"}</button>
        <a className="btn ghost" href={wa} target="_blank" rel="noreferrer">Send on WhatsApp</a>
      </div>
      <p className="meta">This is the only time the link is shown. If it gets lost, open the entry and make a new one.</p>
    </div>
  );
}
