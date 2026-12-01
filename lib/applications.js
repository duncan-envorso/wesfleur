// Tenant details links: a private link a prospective tenant opens (no account) to give the
// details the lease needs. Admins review what comes back and approve it into a tenant record.
import { createHash, randomBytes } from "node:crypto";
import { db } from "./db";
import { emailHtml, esc, mailEnabled, sendMail } from "./mail";
import { todayIso } from "./leases";

const LINK_DAYS = 30;
const hash = (s) => createHash("sha256").update(String(s)).digest("hex");

export const APPLICANT_KINDS = [
  { key: "company", label: "Company (Pty) Ltd" },
  { key: "cc", label: "Close corporation (CC)" },
  { key: "individual", label: "Individual / sole proprietor" },
  { key: "partnership", label: "Partnership" },
  { key: "trust", label: "Trust" },
];
export const kindLabel = (k) => APPLICANT_KINDS.find((x) => x.key === k)?.label || k || "";
const NEEDS_REG = ["company", "cc", "trust"];
const SURETY_ASKED = ["company", "cc", "trust", "partnership"];

// The answers the applicant can give, with limits. Anything else in the request is ignored.
const ANSWERS = {
  kind: 20, legal_name: 200, trading_name: 200, reg_no: 40, id_no: 20, vat_no: 20,
  contact_name: 120, contact_capacity: 80, phone: 40, email: 160, address: 500,
  surety_name: 120, surety_id_no: 20, use: 500, consent_name: 120,
};

export async function createApplicationSchema(q) {
  await q`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS id_no TEXT`;
  await q`CREATE TABLE IF NOT EXISTS tenant_applications (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    unit_id INT REFERENCES units(id),
    tenant_id INT REFERENCES tenants(id) ON DELETE SET NULL,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    token_hash TEXT UNIQUE,
    link_expires TIMESTAMPTZ,
    answers JSONB,
    submitted_at TIMESTAMPTZ,
    submit_ip TEXT,
    decided_at TIMESTAMPTZ,
    decided_by TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
}

const STATUS_LABEL = { open: "Waiting for them", submitted: "To review", approved: "Approved", declined: "Declined" };

function trim(answers = {}) {
  const out = {};
  for (const [k, max] of Object.entries(ANSWERS)) {
    const v = answers[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim().slice(0, max);
    if (s) out[k] = s;
  }
  return out;
}

async function newToken(q, id) {
  const token = randomBytes(24).toString("base64url");
  await q`UPDATE tenant_applications SET token_hash = ${hash(token)}, link_expires = now() + make_interval(days => ${LINK_DAYS})
          WHERE id = ${id}`;
  return token;
}
const linkFor = (origin, token) => `${origin}/apply/${token}`;

// ---- Admin side ----

export async function listApplications() {
  const q = await db();
  const rows = await q`SELECT a.id, a.name, a.email, a.status, a.created_at, a.submitted_at, a.decided_at, a.link_expires, a.tenant_id,
                              u.name AS unit_name, t.trading_name AS tenant_name
                       FROM tenant_applications a LEFT JOIN units u ON u.id = a.unit_id LEFT JOIN tenants t ON t.id = a.tenant_id
                       ORDER BY CASE a.status WHEN 'submitted' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, a.id DESC LIMIT 200`;
  const units = await q`SELECT id, name FROM units ORDER BY sort, id`;
  const tenants = await q`SELECT id, trading_name FROM tenants ORDER BY trading_name`;
  return {
    applications: rows.map((r) => ({ ...r, status_label: STATUS_LABEL[r.status] || r.status, expired: r.status === "open" && r.link_expires && new Date(r.link_expires) < new Date() })),
    units, tenants, mail: mailEnabled(),
  };
}

export async function createApplication(body, user, origin) {
  const q = await db();
  const name = String(body.name || "").trim();
  if (!name) throw new Error("Enter who the link is for");
  const email = String(body.email || "").trim() || null;
  if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new Error("That email address doesn't look right");
  const unitId = body.unit_id ? Number(body.unit_id) : null;
  const tenantId = body.tenant_id ? Number(body.tenant_id) : null;
  const [row] = await q`INSERT INTO tenant_applications (name, email, unit_id, tenant_id, note, created_by)
                        VALUES (${name}, ${email}, ${unitId}, ${tenantId}, ${String(body.note || "").trim() || null}, ${user || null}) RETURNING id`;
  const token = await newToken(q, row.id);
  const url = linkFor(origin, token);
  let emailed = false;
  if (body.send_email && email) {
    await sendInvite(q, row.id, url);
    emailed = true;
  }
  return { id: row.id, url, emailed };
}

async function sendInvite(q, id, url) {
  const [a] = await q`SELECT a.*, u.name AS unit_name FROM tenant_applications a LEFT JOIN units u ON u.id = a.unit_id WHERE a.id = ${id}`;
  if (!a.email) throw new Error("Add their email address first");
  await sendMail({
    to: a.email,
    subject: "Westfleur Centre: your details for the lease",
    html: emailHtml({
      heading: `Hi ${esc(a.name.split(" ")[0])}, please send us your details`,
      paragraphs: [
        `So we can prepare your lease${a.unit_name ? ` for <b>${esc(a.unit_name)}</b>` : ""} at Westfleur Centre, please fill in your details using the link below. It takes about five minutes.`,
        ...(a.note ? [esc(a.note).replace(/\n/g, "<br>")] : []),
        "You'll need your company registration number or ID number, the name of the person who will sign, and the address where you'll accept legal notices.",
      ],
      button: { href: url, label: "Fill in my details" },
      footer: `This link is private to you and works for ${LINK_DAYS} days.`,
    }),
  });
}

export async function getApplication(id) {
  const q = await db();
  const [a] = await q`SELECT a.*, u.name AS unit_name, t.trading_name AS tenant_name
                      FROM tenant_applications a LEFT JOIN units u ON u.id = a.unit_id LEFT JOIN tenants t ON t.id = a.tenant_id
                      WHERE a.id = ${Number(id)}`;
  if (!a) throw new Error("Not found");
  delete a.token_hash;
  const tenants = await q`SELECT id, trading_name, legal_name, reg_no, id_no FROM tenants ORDER BY trading_name`;
  // Suggest an existing tenant with the same registration / ID number or name.
  const ans = a.answers || {};
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const match = a.tenant_id ? null : tenants.find((t) =>
    (ans.reg_no && norm(t.reg_no) === norm(ans.reg_no)) || (ans.id_no && norm(t.id_no) === norm(ans.id_no)) ||
    (ans.legal_name && norm(t.legal_name) === norm(ans.legal_name)) || (ans.trading_name && norm(t.trading_name) === norm(ans.trading_name)));
  return { application: { ...a, status_label: STATUS_LABEL[a.status] || a.status, kind_label: kindLabel(ans.kind) }, tenants, suggested: match?.id || null, mail: mailEnabled() };
}

// What the tenant record gets from the answers.
export function tenantValues(ans = {}) {
  const surety = ans.surety_name ? `${ans.surety_name}${ans.surety_id_no ? ` (ID ${ans.surety_id_no})` : ""}` : null;
  const contact = ans.contact_name ? `${ans.contact_name}${ans.contact_capacity ? ` (${ans.contact_capacity})` : ""}` : null;
  return {
    trading_name: ans.trading_name || ans.legal_name || null,
    legal_name: ans.legal_name || null,
    reg_no: ans.reg_no || null,
    id_no: ans.id_no || null,
    vat_no: ans.vat_no || null,
    contact_name: contact,
    email: ans.email || null,
    phone: ans.phone || null,
    postal_address: ans.address || null,
    surety_name: surety,
  };
}

function summary(a, ans) {
  return [
    `Details received through the tenant details link${a.submitted_at ? ` on ${String(new Date(a.submitted_at).toISOString()).slice(0, 10)}` : ""}.`,
    `Lessee: ${ans.legal_name || "—"} (${kindLabel(ans.kind)})${ans.trading_name ? `, trading as ${ans.trading_name}` : ""}.`,
    ans.reg_no ? `Reg. no. ${ans.reg_no}.` : "", ans.id_no ? `ID no. ${ans.id_no}.` : "", ans.vat_no ? `VAT no. ${ans.vat_no}.` : "",
    `Signatory: ${ans.contact_name || "—"}${ans.contact_capacity ? ` (${ans.contact_capacity})` : ""}.`,
    `Address for notices: ${ans.address || "—"}.`,
    ans.surety_name ? `Surety offered: ${ans.surety_name}${ans.surety_id_no ? `, ID ${ans.surety_id_no}` : ""}.` : "No surety given.",
    ans.use ? `Intended use: ${ans.use}.` : "",
    a.unit_name ? `Premises: ${a.unit_name}.` : "",
    `POPIA consent given by ${ans.consent_name || "—"}${a.submit_ip ? ` from IP ${a.submit_ip}` : ""}.`,
  ].filter(Boolean).join(" ");
}

export async function applicationAction(id, body, user, origin) {
  const q = await db();
  const [a] = await q`SELECT a.*, u.name AS unit_name FROM tenant_applications a LEFT JOIN units u ON u.id = a.unit_id WHERE a.id = ${Number(id)}`;
  if (!a) throw new Error("Not found");

  if (body.action === "new_link") {
    if (!["open", "submitted"].includes(a.status)) throw new Error("This one is closed");
    await q`UPDATE tenant_applications SET status = 'open' WHERE id = ${a.id}`;
    const url = linkFor(origin, await newToken(q, a.id));
    if (body.send_email) await sendInvite(q, a.id, url);
    return { url, emailed: !!body.send_email };
  }
  if (body.action === "delete") {
    if (a.status === "approved") throw new Error("Approved details are kept as a record");
    await q`DELETE FROM tenant_applications WHERE id = ${a.id}`;
    return { deleted: true };
  }
  if (body.action === "decline") {
    if (a.status === "approved") throw new Error("Already approved");
    await q`UPDATE tenant_applications SET status = 'declined', token_hash = NULL, decided_at = now(), decided_by = ${user || null} WHERE id = ${a.id}`;
    return { ok: true };
  }
  if (body.action === "approve") {
    if (a.status !== "submitted") throw new Error("Nothing to approve yet: they haven't sent their details");
    const ans = a.answers || {};
    const vals = tenantValues(ans);
    let tenantId = body.tenant_id ? Number(body.tenant_id) : null;
    if (tenantId) {
      const [t] = await q`SELECT id FROM tenants WHERE id = ${tenantId}`;
      if (!t) throw new Error("That tenant no longer exists");
      // Their answers replace what's on file; blanks leave the existing value alone.
      const keys = Object.keys(vals).filter((k) => vals[k] !== null && k !== "trading_name");
      if (keys.length) {
        await q.query(`UPDATE tenants SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")} WHERE id = $${keys.length + 1}`,
          [...keys.map((k) => vals[k]), tenantId]);
      }
    } else {
      if (!vals.trading_name) throw new Error("They didn't give a name");
      const keys = Object.keys(vals).filter((k) => vals[k] !== null);
      const [row] = await q.query(`INSERT INTO tenants (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        keys.map((k) => vals[k]));
      tenantId = row.id;
    }
    await q`INSERT INTO tenant_events (tenant_id, event_date, kind, text) VALUES (${tenantId}, ${todayIso()}, 'Lease', ${summary(a, ans)})`;
    await q`UPDATE tenant_applications SET status = 'approved', tenant_id = ${tenantId}, token_hash = NULL, decided_at = now(), decided_by = ${user || null}
            WHERE id = ${a.id}`;
    return { tenant_id: tenantId };
  }
  throw new Error("Unknown action");
}

// ---- Applicant side (no account; the link is the key) ----

async function byToken(q, token) {
  if (!token || token.length < 20) throw new Error("This link isn't valid");
  const [a] = await q`SELECT a.*, u.name AS unit_name FROM tenant_applications a LEFT JOIN units u ON u.id = a.unit_id
                      WHERE a.token_hash = ${hash(token)}`;
  if (!a) throw new Error("This link isn't valid any more. Ask Westfleur Centre for a new one.");
  if (a.status === "open" && a.link_expires && new Date(a.link_expires) < new Date()) {
    throw new Error("This link has expired. Ask Westfleur Centre for a new one.");
  }
  return a;
}

export async function publicApplication(token) {
  const q = await db();
  const a = await byToken(q, token);
  return {
    name: a.name, unit: a.unit_name, note: a.note, status: a.status,
    answers: a.status === "open" ? { email: a.email || "", ...(a.answers || {}) } : null,
    kinds: APPLICANT_KINDS,
  };
}

export async function submitApplication(token, body, meta) {
  const q = await db();
  const a = await byToken(q, token);
  if (a.status !== "open") throw new Error("We already have your details. Contact Westfleur Centre to change anything.");
  const ans = trim(body.answers);
  const need = (k, msg) => { if (!ans[k]) throw new Error(msg); };
  if (!APPLICANT_KINDS.some((k) => k.key === ans.kind)) throw new Error("Choose who is renting the premises");
  need("legal_name", ans.kind === "individual" ? "Enter your full name" : "Enter the registered name");
  if (NEEDS_REG.includes(ans.kind)) need("reg_no", "Enter the registration number");
  if (ans.kind === "individual") {
    need("id_no", "Enter your ID or passport number");
    delete ans.surety_name; delete ans.surety_id_no; delete ans.reg_no;
  } else if (!SURETY_ASKED.includes(ans.kind)) {
    delete ans.surety_name; delete ans.surety_id_no;
  }
  need("contact_name", "Enter the name of the person who will sign the lease");
  need("phone", "Enter a phone number");
  need("email", "Enter an email address");
  if (!/^\S+@\S+\.\S+$/.test(ans.email)) throw new Error("That email address doesn't look right");
  need("address", "Enter the address where you'll accept legal notices");
  if (ans.surety_name && !ans.surety_id_no) throw new Error("Enter the surety's ID number");
  if (!body.consent) throw new Error("Tick the box to agree to how we use your information");
  need("consent_name", "Type your name to confirm");

  await q`UPDATE tenant_applications SET answers = ${JSON.stringify(ans)}::jsonb, status = 'submitted', submitted_at = now(), submit_ip = ${meta?.ip || null}
          WHERE id = ${a.id} AND status = 'open'`;

  const office = process.env.OFFICE_EMAIL || process.env.MAIL_REPLY_TO || process.env.GMAIL_USER;
  if (mailEnabled() && office) {
    try {
      await sendMail({
        to: office,
        subject: `Tenant details received: ${ans.legal_name}`,
        html: emailHtml({
          heading: "New tenant details to review",
          paragraphs: [`<b>${esc(ans.legal_name)}</b>${ans.trading_name ? ` (trading as ${esc(ans.trading_name)})` : ""} sent their details${a.unit_name ? ` for <b>${esc(a.unit_name)}</b>` : ""}.`,
            "Open Tenants → Tenant details in the app to check them and approve."],
        }),
      });
    } catch { /* the details are saved; the email is only a heads-up */ }
  }
  return { ok: true };
}
