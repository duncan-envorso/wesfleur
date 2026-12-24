// Users, invoices, credit notes and payments.
export const DEFAULT_BILLING = {
  company_name: "Westfleur Centre (Pty) Ltd",
  reg_no: "2019/339584/07",
  address: "25 Wesfleur Circle\nAvondale, Atlantis\n7349",
  email: "kirahmatthews@gmail.com",
  phone: "",
  bank_name: "First National Bank",
  account_name: "Westfleur Centre (Pty) Ltd",
  account_no: "63008524414",
  branch_code: "250655",
  vat_registered_from: "", // YYYY-MM-DD once registered; invoices issued from then add VAT
  vat_number: "",
  vat_rate: 0.15,
  due_days: 7,
  prefix: "INV",
  credit_prefix: "CN",
  utility_split: "let", // "let": divide by area actually let (as the leases say); "total": divide by building_area_m2
  building_area_m2: 1120, // whole building rentable area (Duncan, 3 Dec 2026)
  footer: "Rent is payable monthly in advance. Late payments bear interest at prime + 3% as set out in your lease.",
};

// Operating costs from the signed leases, and refuse amounts as on the Nov 2026 invoices.
const OPEX = [
  { tenant: "Something Meaty%", start: "2025-11-01", amount: 190, pct: 7 },
  { tenant: "Visfabriek%", start: "2025-11-01", amount: 389, pct: 7 },
  { tenant: "JVC J%", start: "2025-10-01", amount: 290, pct: 5 },
  { tenant: "Marebole%", start: "2026-06-01", amount: 315, pct: 7 },
  { tenant: "Kekkel%", start: "2027-05-01", amount: 318, pct: 7 },
];
const REFUSE = { 1: 63.37, 2: 53.03, 3: 129.75, 4: 20.68, 5: 22.35, 6: 21.01, 8: 29.69, 9: 5.67, 10: 33.35 };

export async function createBillingSchema(q) {
  await q`CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    name TEXT,
    role TEXT NOT NULL DEFAULT 'reader',
    password_hash TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    last_login TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await q`ALTER TABLE leases ADD COLUMN IF NOT EXISTS opex_amount NUMERIC(12,2)`;
  await q`ALTER TABLE leases ADD COLUMN IF NOT EXISTS opex_escalation_pct NUMERIC(6,3)`;
  await q`ALTER TABLE leases ADD COLUMN IF NOT EXISTS utility_split TEXT`; // null = centre setting; 'let' or 'total'
  // null = due a set number of days after the invoice date (billing settings); 'month_end' = rent paid in
  // arrears, due on the last day of the month invoiced (e.g. the gym lease, clause 3.2).
  await q`ALTER TABLE leases ADD COLUMN IF NOT EXISTS rent_due TEXT`;
  await q`ALTER TABLE units ADD COLUMN IF NOT EXISTS refuse_monthly NUMERIC(12,2)`;
  await q`CREATE TABLE IF NOT EXISTS invoices (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'invoice',
    number TEXT UNIQUE,
    tenant_id INT NOT NULL REFERENCES tenants(id),
    lease_id INT REFERENCES leases(id),
    period TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    issue_date TEXT,
    due_date TEXT,
    vat_registered BOOLEAN NOT NULL DEFAULT false,
    subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
    vat NUMERIC(12,2) NOT NULL DEFAULT 0,
    total NUMERIC(12,2) NOT NULL DEFAULT 0,
    credit_of INT REFERENCES invoices(id),
    notes TEXT,
    warnings JSONB NOT NULL DEFAULT '[]',
    created_by TEXT,
    issued_by TEXT,
    issued_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await q`CREATE TABLE IF NOT EXISTS invoice_lines (
    id SERIAL PRIMARY KEY,
    invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    sort INT NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'other',
    description TEXT NOT NULL,
    quantity NUMERIC(14,4),
    unit TEXT,
    unit_price NUMERIC(14,4),
    amount NUMERIC(12,2) NOT NULL
  )`;
  await q`CREATE TABLE IF NOT EXISTS payments (
    id SERIAL PRIMARY KEY,
    tenant_id INT NOT NULL REFERENCES tenants(id),
    paid_on TEXT NOT NULL,
    amount NUMERIC(12,2) NOT NULL,
    reference TEXT,
    note TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await q`CREATE TABLE IF NOT EXISTS city_bills (
    period TEXT PRIMARY KEY,
    bill_date TEXT,
    account_no TEXT,
    water_fixed NUMERIC(12,2) NOT NULL DEFAULT 0,
    sewer_fixed NUMERIC(12,2) NOT NULL DEFAULT 0,
    refuse NUMERIC(12,2) NOT NULL DEFAULT 0,
    water_kl NUMERIC(12,3),
    notes TEXT,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  // City meters on the centre's account that serve one tenant: recharged at the billed amount.
  await q`CREATE TABLE IF NOT EXISTS city_bill_items (
    id SERIAL PRIMARY KEY,
    period TEXT NOT NULL,
    unit_code TEXT NOT NULL,
    service TEXT NOT NULL DEFAULT 'electricity',
    meter_no TEXT,
    usage NUMERIC(14,3),
    usage_unit TEXT,
    usage_period TEXT,
    amount NUMERIC(12,2) NOT NULL
  )`;
  // A City meter shared by a group of tenants (split by their floor area), e.g. C-XJK3343.
  await q`CREATE TABLE IF NOT EXISTS city_shared_meters (
    meter_no TEXT PRIMARY KEY,
    service TEXT NOT NULL DEFAULT 'water',
    description TEXT,
    active BOOLEAN NOT NULL DEFAULT true
  )`;
  await q`CREATE TABLE IF NOT EXISTS city_shared_meter_members (
    meter_no TEXT NOT NULL REFERENCES city_shared_meters(meter_no) ON DELETE CASCADE,
    tenant_id INT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    PRIMARY KEY (meter_no, tenant_id)
  )`;
  await q`ALTER TABLE city_bill_items ADD COLUMN IF NOT EXISTS shared BOOLEAN NOT NULL DEFAULT false`;
  await q`ALTER TABLE city_bill_items ALTER COLUMN unit_code DROP NOT NULL`;
  // The rest of the City bill, so recoveries can be compared with the whole account (all excl VAT except rates).
  for (const col of ["rates", "water_use", "sewer_use", "bulk_elec", "bulk_elec_fixed", "bulk_elec_kwh", "other_charges"]) {
    await q.query(`ALTER TABLE city_bills ADD COLUMN IF NOT EXISTS ${col} NUMERIC(14,3)`);
  }
  // Prepaid (Citiq) sub-meters behind the City's bulk electricity meters. Citiq pays the owner the
  // tokens tenants buy, less its fees; each month's building statement is recorded per meter.
  await q`CREATE TABLE IF NOT EXISTS prepaid_meters (
    meter_no TEXT PRIMARY KEY,
    label TEXT,
    unit_code TEXT,
    active BOOLEAN NOT NULL DEFAULT true
  )`;
  await q`CREATE TABLE IF NOT EXISTS city_prepaid (
    id SERIAL PRIMARY KEY,
    period TEXT NOT NULL,
    meter_no TEXT NOT NULL,
    unit_code TEXT,
    label TEXT,
    kwh NUMERIC(14,3),
    tokens NUMERIC(12,2) NOT NULL DEFAULT 0,
    recovery NUMERIC(12,2) NOT NULL DEFAULT 0,
    statement_period TEXT
  )`;
  // Which month a payment is for (rent is paid in advance, so 30 Oct can pay November).
  await q`ALTER TABLE payments ADD COLUMN IF NOT EXISTS period TEXT`;
  await q`UPDATE payments SET period = CASE WHEN note ILIKE 'November 2026%' THEN '2026-11' ELSE substr(paid_on, 1, 7) END WHERE period IS NULL`;
  await q`CREATE TABLE IF NOT EXISTS expenses (
    id SERIAL PRIMARY KEY,
    spent_on TEXT NOT NULL,
    period TEXT NOT NULL,
    supplier TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT,
    amount NUMERIC(12,2) NOT NULL,
    vat NUMERIC(12,2) NOT NULL DEFAULT 0,
    method TEXT,
    reference TEXT,
    unit_code TEXT,
    receipt_url TEXT,
    receipt_name TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await q`CREATE TABLE IF NOT EXISTS income (
    id SERIAL PRIMARY KEY,
    received_on TEXT NOT NULL,
    period TEXT NOT NULL,
    payer TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT,
    amount NUMERIC(12,2) NOT NULL,
    method TEXT,
    reference TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await q`CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START 455`;
  await q`CREATE SEQUENCE IF NOT EXISTS credit_number_seq START 1`;
  await q`INSERT INTO settings (key, value) VALUES ('billing', ${JSON.stringify(DEFAULT_BILLING)}) ON CONFLICT (key) DO NOTHING`;

  await q`CREATE TABLE IF NOT EXISTS data_updates (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  const [done] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'billing-opex-refuse'`;
  if (!done) {
    for (const o of OPEX) {
      await q`UPDATE leases SET opex_amount = ${o.amount}, opex_escalation_pct = ${o.pct}
              WHERE opex_amount IS NULL AND start_date = ${o.start}
                AND tenant_id IN (SELECT id FROM tenants WHERE trading_name ILIKE ${o.tenant})`;
    }
    for (const [code, amt] of Object.entries(REFUSE)) {
      await q`UPDATE units SET refuse_monthly = ${amt} WHERE code = ${code} AND refuse_monthly IS NULL`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('billing-opex-refuse') ON CONFLICT DO NOTHING`;
  }
  // City of Cape Town account 231703234, tax invoice 240010083074 dated 23 Oct 2026, recovered on November 2026 invoices.
  const [cb] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'city-bill-2026-11'`;
  if (!cb) {
    await q`INSERT INTO city_bills (period, bill_date, account_no, water_fixed, sewer_fixed, refuse, water_kl, notes, updated_by)
            VALUES ('2026-11', '2026-10-23', '231703234', 733.82, 527.47, 442.60, 110,
                    'Tax invoice 240010083074. Water/sewerage 19 Sep – 19 Oct 2026 (meters ZXM003 20mm R286.45 + R205.90, C-XJK3343 25mm R447.37 + R321.57). Refuse 2 x 240L bins, 2 Sep – 1 Oct.',
                    'loaded from City bill')
            ON CONFLICT (period) DO NOTHING`;
    await q`INSERT INTO data_updates (id) VALUES ('city-bill-2026-11') ON CONFLICT DO NOTHING`;
  }
  // City meter 74861 on the centre account is Visfabriek's (Shop 3) electricity: billed from the City bill.
  // Something Meaty (Shop 1) buys its own prepaid electricity, so its meter card is retired.
  const [e1] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'visfabriek-electricity-city-meter'`;
  if (!e1) {
    await q`UPDATE meters SET active = false, recharge = false, name = 'Shop 1 electricity (prepaid — tenant buys own, not recharged)'
            WHERE shop = '1' AND type = 'electricity'`;
    const [has] = await q`SELECT 1 AS x FROM city_bill_items WHERE period = '2026-11' AND meter_no = '74861'`;
    if (!has) {
      await q`INSERT INTO city_bill_items (period, unit_code, service, meter_no, usage, usage_unit, usage_period, amount)
              VALUES ('2026-11', '3', 'electricity', '74861', 9853, 'kWh', '16 Sep – 15 Oct 2026', 33177.91)`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('visfabriek-electricity-city-meter') ON CONFLICT DO NOTHING`;
  }
  // C-XJK3343 (25 mm) serves JVC, Marebole, SA Funerals and T Adams, who have no sub-meters of their own.
  // ZXM003's fixed charges then fall on the other shops only.
  const [sm] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'shared-meter-c-xjk3343'`;
  if (!sm) {
    await q`INSERT INTO city_shared_meters (meter_no, service, description)
            VALUES ('C-XJK3343', 'water', '25 mm water connection serving Shops 5, 6, 9 and T Adams') ON CONFLICT DO NOTHING`;
    for (const pat of ["JVC%", "Marebole%", "SA Funerals%", "T Adams%"]) {
      await q`INSERT INTO city_shared_meter_members (meter_no, tenant_id)
              SELECT 'C-XJK3343', id FROM tenants WHERE trading_name ILIKE ${pat} ON CONFLICT DO NOTHING`;
    }
    // These shops have no water sub-meters (old invoices charged a flat R84.39), so retire their reading cards.
    await q`UPDATE meters SET active = false, recharge = false WHERE type = 'water' AND shop IN ('5', '6', '9')`;
    // November bill: C-XJK3343 = 0 kL + fixed R447.37 water + R321.57 sewerage; fixed charges left on ZXM003 only.
    await q`UPDATE city_bills SET water_fixed = 286.45, sewer_fixed = 205.90
            WHERE period = '2026-11' AND water_fixed = 733.82 AND sewer_fixed = 527.47`;
    const [has] = await q`SELECT 1 AS x FROM city_bill_items WHERE period = '2026-11' AND meter_no = 'C-XJK3343'`;
    if (!has) {
      await q`INSERT INTO city_bill_items (period, unit_code, service, meter_no, usage, usage_unit, usage_period, amount, shared)
              VALUES ('2026-11', NULL, 'water', 'C-XJK3343', 0, 'kL', '19 Sep – 19 Oct 2026', 768.94, true)`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('shared-meter-c-xjk3343') ON CONFLICT DO NOTHING`;
  }
  // T Adams occupies 30 m² (Duncan, 3 Nov 2026) — recorded as Shop 7, the only unit without a tenant.
  const [ta] = await q`SELECT 1 AS x FROM data_updates WHERE id = 't-adams-shop-7'`;
  if (!ta) {
    await q`UPDATE units SET area_m2 = 30 WHERE code = '7' AND area_m2 IS NULL`;
    const [u7] = await q`SELECT id FROM units WHERE code = '7'`;
    const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE 'T Adams%' ORDER BY id LIMIT 1`;
    if (u7 && t) {
      await q`UPDATE leases SET unit_id = ${u7.id} WHERE tenant_id = ${t.id} AND unit_id IS NULL AND status <> 'ended'`;
      await q`UPDATE meters SET tenant = 'T Adams', active = false, recharge = false WHERE shop = '7' AND type = 'water'`;
      await q`INSERT INTO tenant_events (tenant_id, event_date, kind, text)
              VALUES (${t.id}, '2026-11-03', 'Note', 'Unit recorded as Shop 7, 30 m² (Duncan, 3 Nov 2026). Shares water meter C-XJK3343 with JVC, Marebole and SA Funerals.')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('t-adams-shop-7') ON CONFLICT DO NOTHING`;
  }
  // November 2026 rent received in advance (FNB 63008524414 statement to 3 Nov 2026).
  const [np] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'payments-2026-11-fnb'`;
  if (!np) {
    const pays = [
      ["Marebole%", "2026-10-30", 7922.52, "FNB 30 Oct 2026 — MAREBOLE WC OFFICE"],
      ["JVC J%", "2026-10-29", 7000.00, "FNB 29 Oct 2026 — FNB APP PAYMENT FROM JVC"],
      ["T Adams%", "2026-10-28", 3500.00, "FNB 28 Oct 2026 — CAPITEC T ADAMS"],
    ];
    for (const [pat, on, amt, ref] of pays) {
      const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE ${pat} ORDER BY id LIMIT 1`;
      if (!t) continue;
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE tenant_id = ${t.id} AND paid_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${t.id}, ${on}, ${amt}, ${ref}, 'November 2026 rent, paid in advance', 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('payments-2026-11-fnb') ON CONFLICT DO NOTHING`;
  }
  // Expenses are recorded from November 2026 only (Duncan, 3 Nov 2026): remove the Sep/Oct Renasa
  // lines an earlier update may have added, and record November's gym wages from the FNB statement.
  const [en] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'expenses-november-2026'`;
  if (!en) {
    await q`DELETE FROM expenses WHERE created_by = 'bank statement import'
              AND reference IN ('ECIARENASADBNR000252 RF1UPR86', 'ECIARENASADBNR000252 RF1UZ8NZ')`;
    for (const ref of ["Salary- Gym (1 of 2)", "Salary- Gym (2 of 2)"]) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref} AND spent_on = '2026-11-03'`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES ('2026-11-03', '2026-11', 'Gym staff', 'wages', 'Gym staff salary, November 2026', 6000, 0, 'EFT', ${ref},
                                'From FNB statement 63008524414. Keep payslips; PAYE/UIF still to be regularised.', 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('expenses-november-2026') ON CONFLICT DO NOTHING`;
  }
  // Old Mutual debit orders are personal policies (Duncan, 3 Nov 2026): recorded as personal, for the director's loan account.
  const [om] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'expenses-old-mutual-2026-11'`;
  if (!om) {
    for (const [amt, ref] of [[841.02, "OLD MUTUAL0000D4302C 261101"], [276.81, "OLD MUTUAL0000D43167 261101"]]) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES ('2026-11-02', '2026-11', 'Old Mutual', 'personal', 'Personal insurance policy premium (debit order)', ${amt}, 0, 'Debit order', ${ref},
                                'Personal policy paid from the company account — book to the director''s loan account, not a company expense.', 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('expenses-old-mutual-2026-11') ON CONFLICT DO NOTHING`;
  }
  // "DIRECTOR SALARY" transfers are drawings on the director's loan account until payroll exists (Duncan, 3 Nov 2026).
  const [dl] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'expenses-director-loan-2026-11'`;
  if (!dl) {
    const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = 'DIRECTOR SALARY 2026-11-02' AND spent_on = '2026-11-02'`;
    if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                      VALUES ('2026-11-02', '2026-11', 'Director', 'director_loan', 'Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings', 1000, 0, 'EFT',
                              'DIRECTOR SALARY 2026-11-02', 'Recorded on the director''s loan account until a payroll with PAYE is in place.', 'bank statement import')`;
    await q`INSERT INTO data_updates (id) VALUES ('expenses-director-loan-2026-11') ON CONFLICT DO NOTHING`;
  }
  // November 2026 gym membership income from the FNB statement (to 3 Nov).
  const [gi] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'income-gym-2026-11'`;
  if (!gi) {
    for (const [payer, amt] of [["Ethan Milton", 250], ["E Bowers", 250], ["Naldo", 400]]) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE payer = ${payer} AND received_on = '2026-11-02' AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, created_by)
                        VALUES ('2026-11-02', '2026-11', ${payer}, 'gym_membership', 'Gym membership, November 2026', ${amt}, 'EFT', ${payer}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('income-gym-2026-11') ON CONFLICT DO NOTHING`;
  }
  // Rest of the 23 Oct 2026 City bill, and the Citiq building statement for 1–30 Sep 2026 (generated 7 Oct 2026).
  // Bulk electricity = meters 3687848 + 3687919, which feed the Citiq prepaid sub-meters.
  const [pp] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'city-bill-full-and-citiq-2026-11'`;
  if (!pp) {
    await q`UPDATE city_bills SET rates = 10118.20, water_use = 4351.60, sewer_use = 3090.07,
              bulk_elec = 7847.58, bulk_elec_fixed = 4204.18, bulk_elec_kwh = 1239, other_charges = 179.13
            WHERE period = '2026-11' AND rates IS NULL`;
    const citiq = [
      ["54730327472", "2 Marbole", "5", 0, 0, 0],
      ["54730327662", "3 Potters", "10", 93.8, 350, 279.10],
      ["54730327530", "4 S A fun", "9", 48.2, 180, 132.36],
      ["54730327654", "5 Design", "4", 26.8, 100, 63.31],
      ["54220992363", "6 mercy &", "8", 388.6, 1450, 1251.50],
      ["54730327605", "7 office", "7", 0, 0, 0],
      ["54730327555", "8 joseph", "6", 53.6, 200, 149.62],
    ];
    for (const [m, label, unit] of citiq) {
      await q`INSERT INTO prepaid_meters (meter_no, label, unit_code) VALUES (${m}, ${label}, ${unit}) ON CONFLICT DO NOTHING`;
    }
    const [has] = await q`SELECT 1 AS x FROM city_prepaid WHERE period = '2026-11'`;
    if (!has) for (const [m, label, unit, kwh, tokens, rec] of citiq) {
      await q`INSERT INTO city_prepaid (period, meter_no, unit_code, label, kwh, tokens, recovery, statement_period)
              VALUES ('2026-11', ${m}, ${unit}, ${label}, ${kwh}, ${tokens}, ${rec}, '1–30 Sep 2026')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('city-bill-full-and-citiq-2026-11') ON CONFLICT DO NOTHING`;
  }
  // City of Cape Town account 231703234, tax invoice 201012279973 as at 24 Nov 2026 (due 21 Dec 2026), recovered on
  // December 2026 invoices. Amounts excl. VAT as on the bill. other_charges = disconnection charge R339.04 (+VAT) plus
  // interest R227.94 (no VAT), held as R537.25 excl. VAT so that it grosses up to the R617.84 billed.
  const [cb12] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'city-bill-2026-12'`;
  if (!cb12) {
    await q`INSERT INTO city_bills (period, bill_date, account_no, water_fixed, sewer_fixed, refuse, water_kl, rates, water_use, sewer_use,
                                    bulk_elec, bulk_elec_fixed, bulk_elec_kwh, other_charges, notes, updated_by)
            VALUES ('2026-12', '2026-11-24', '231703234', 286.45, 205.90, 442.60, 76, 10792.75, 3006.56, 2134.95,
                    7782.89, 4204.18, 1217, 537.25,
                    'Tax invoice 201012279973, as at 24 Nov 2026, due 21 Dec 2026. Current account R69,671.34 + arrears instalment R10,000 = R79,671.34. Rates 2 Oct – 2 Nov on R7,280,000. Bulk electricity 3687848 (768 kWh) + 3687919 (449 kWh), 16 Oct – 16 Nov. Water/sewerage 20 Oct – 18 Nov: ZXM003 76 kL (sewerage 72.2 kL), C-XJK3343 0 kL. Refuse 2 x 240L bins. Other charges: disconnection charge R339.04 + VAT and interest R227.94. Arrears arrangement balance R640,979.92; total liability R798,295.56.',
                    'loaded from City bill')
            ON CONFLICT (period) DO NOTHING`;
    const [has] = await q`SELECT 1 AS x FROM city_bill_items WHERE period = '2026-12'`;
    if (!has) {
      await q`INSERT INTO city_bill_items (period, unit_code, service, meter_no, usage, usage_unit, usage_period, amount, shared)
              VALUES ('2026-12', '3', 'electricity', '74861', 10824, 'kWh', '16 Oct – 16 Nov 2026', 36033.23, false)`;
      await q`INSERT INTO city_bill_items (period, unit_code, service, meter_no, usage, usage_unit, usage_period, amount, shared)
              VALUES ('2026-12', NULL, 'water', 'C-XJK3343', 0, 'kL', '20 Oct – 18 Nov 2026', 768.94, true)`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('city-bill-2026-12') ON CONFLICT DO NOTHING`;
  }
  // Water billing from December 2026 (Duncan, 25 Nov 2026): nobody is charged for C-XJK3343 (the company carries it until
  // it is removed); SA Funerals (Shop 9) has its own water meter; Shops without a water meter (Marebole, JVC, T Adams)
  // share the main meter's unmetered balance by area and pay their area share of ZXM003's fixed charges like everyone.
  const [wb] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'water-unmetered-balance-2026-12'`;
  if (!wb) {
    await q`UPDATE city_shared_meters SET active = false, description = 'Unused 25 mm connection — not recharged; company carries it (Duncan, 25 Nov 2026)'
            WHERE meter_no = 'C-XJK3343'`;
    await q`UPDATE meters SET active = true, recharge = true WHERE type = 'water' AND shop = '9'`;
    await q`UPDATE meters SET name = 'City main meter C-XJK3343 (25 mm, unused)', tenant = 'Westfleur Centre (City bill)'
            WHERE is_main AND type = 'water' AND name ILIKE '%C-XJK3343%'`;
    await q`INSERT INTO data_updates (id) VALUES ('water-unmetered-balance-2026-12') ON CONFLICT DO NOTHING`;
  }
  // CN0000001 was issued against Marebole's INV0000464 by accident (Duncan, 25 Nov 2026): remove it and put
  // INV0000464 back to a draft that keeps its number. Only if CN0000001 is still the only credit note.
  const [cnfix] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'undo-cn0000001-2026-11'`;
  if (!cnfix) {
    const [inv] = await q`SELECT id FROM invoices WHERE number = 'INV0000464' AND kind = 'invoice'`;
    const [cn] = inv ? await q`SELECT id FROM invoices WHERE number = 'CN0000001' AND kind = 'credit' AND credit_of = ${inv.id}` : [];
    const [{ others }] = await q`SELECT count(*)::int AS others FROM invoices WHERE kind = 'credit' AND number <> 'CN0000001'`;
    if (inv && cn && others === 0) {
      await q`DELETE FROM invoice_lines WHERE invoice_id = ${cn.id}`;
      await q`DELETE FROM invoices WHERE id = ${cn.id}`;
      await q`UPDATE invoices SET status = 'draft', issued_at = NULL, issued_by = NULL WHERE id = ${inv.id}`;
      await q`SELECT setval('credit_number_seq', 1, false)`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('undo-cn0000001-2026-11') ON CONFLICT DO NOTHING`;
  }
  // INV0000464 (Marebole, December 2026) issued by accident a second time (Duncan, 25 Nov 2026): back to draft.
  const [re464] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'undo-issue-inv0000464-2'`;
  if (!re464) {
    await q`UPDATE invoices i SET status = 'draft', issued_at = NULL, issued_by = NULL
            WHERE i.number = 'INV0000464' AND i.kind = 'invoice' AND i.status = 'issued'
              AND NOT EXISTS (SELECT 1 FROM invoices c WHERE c.credit_of = i.id AND c.kind = 'credit')`;
    await q`INSERT INTO data_updates (id) VALUES ('undo-issue-inv0000464-2') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 3–6 Nov 2026 (balance R21,996.19): items not already recorded.
  const [f6] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-11-03-to-06'`;
  if (!f6) {
    const pays = [
      ["Kekkel en Kraai%", "2026-11-05", 24286.50, "FNB 5 Nov 2026 — Kekkel en Kraai Atlantis", "November 2026 rent"],
      ["SA Funerals%", "2026-11-05", 4130.00, "FNB 5 Nov 2026 — ADT CASH DEPO SA FUNERAL TRUST/ATL", "November 2026 rent (cash deposit)"],
      ["Merce%", "2026-11-05", 3400.00, "FNB 5 Nov 2026 — ADT CASH DEPO ATLANTIS MERS", "Cash deposit referenced 'ATLANTIS MERS' — taken as Merce & Pedros; confirm"],
      ["Something Meaty%", "2026-11-05", 66905.00, "FNB 5 Nov 2026 — CASH DEPOSIT BRACKFEL SWEETLIPS", "Sweetlips cash deposit; larger of the two taken as Shop 1 (invoice carries the 74861 electricity) — confirm split"],
      ["Visfabriek%", "2026-11-05", 29288.00, "FNB 5 Nov 2026 — CASH DEPOSIT BRACKFEL SWEETLIPS", "Sweetlips cash deposit; smaller of the two taken as Shop 3 — confirm split"],
    ];
    for (const [pat, on, amt, ref, note] of pays) {
      const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE ${pat} ORDER BY id LIMIT 1`;
      if (!t) continue;
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE tenant_id = ${t.id} AND paid_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${t.id}, ${on}, ${amt}, ${ref}, ${note}, 'bank statement import')`;
    }
    const inc = [
      ["2026-11-03", "L Schwartz", "gym_membership", "Gym membership, November 2026", 500, "EFT", "CAPITEC L SCHWARTZ"],
      ["2026-11-03", "T Karolus", "gym_membership", "Gym membership, November 2026", 400, "EFT", "CAPITEC T KAROLUS"],
      ["2026-11-05", "Conrad John", "gym_membership", "Gym membership, November 2026", 350, "EFT", "CAPITEC CONRAD JOHN"],
      ["2026-11-05", "Rebel Fitness", "gym_cash", "Gym cash takings deposited", 5480, "Cash deposit", "ADT CASH DEPO ATLANTIS REBEL FITNESS"],
    ];
    for (const [on, payer, cat, desc, amt, method, ref] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE payer = ${payer} AND received_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, created_by)
                        VALUES (${on}, '2026-11', ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, 'bank statement import')`;
    }
    const exp = [
      ["2026-11-03", "FNB card", "other", "Card purchase — not yet identified", 321.75, "Card", "FNB CARD 8812710185656000 2026-11-03",
       "Find the slip and say what it was for; personal spend goes to the director's loan account."],
      ["2026-11-03", "Scheduled transfer", "other", "Scheduled transfer — recipient not shown", 1000, "EFT", "SCHEDULE TRANSFER 2026-11-03 R1000",
       "Identify the recipient. If it went to the director or a personal account, re-categorise as director's loan."],
      ["2026-11-03", "Scheduled transfer", "other", "Scheduled transfer — recipient not shown", 500, "EFT", "SCHEDULE TRANSFER 2026-11-03 R500",
       "Identify the recipient. If it went to the director or a personal account, re-categorise as director's loan."],
      ["2026-11-05", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 500, "EFT", "DIRECTOR SALARY 2026-11-05 R500",
       "Recorded on the director's loan account until a payroll with PAYE is in place."],
      ["2026-11-05", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 2500, "EFT", "DIRECTOR SALARY 2026-11-05 R2500",
       "Recorded on the director's loan account until a payroll with PAYE is in place."],
      ["2026-11-05", "Kempston Group", "vehicle_finance", "Vehicle finance instalment, November 2026", 40000, "EFT", "LOAN REPAYMENT 2026-11-05",
       "Only the interest portion is deductible — get the Kempston statement for the split."],
      ["2026-11-05", "City of Cape Town", "municipal", "Payment on account 231703234 (Oct 2026 bill, arrears)", 60000, "EFT", "MUNCIPAL BILL 2026-11-05",
       "Against tax invoice 240010083074 (due 17 Nov 2026). Keep the bill and proof of payment."],
      ["2026-11-06", "City of Cape Town", "municipal", "Payment on account 231703234 (arrangement instalment)", 10000, "EFT", "MUNCIPAL BILL 2026-11-06",
       "Matches the R10,000 monthly arrangement instalment. Keep proof of payment."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-11-03-to-06') ON CONFLICT DO NOTHING`;
  }
  // Potter's House cash deposit, 6 Nov 2026 (FNB balance after R29,546.19).
  const [ph] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'payment-potters-2026-11-06'`;
  if (!ph) {
    const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE 'Potter%' ORDER BY id LIMIT 1`;
    if (t) {
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE tenant_id = ${t.id} AND paid_on = '2026-11-06' AND amount = 7550`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${t.id}, '2026-11-06', 7550, 'FNB 6 Nov 2026 — ADT CASH DEPO ATLANTIS POTTERS HOUSE',
                                'November 2026 rent (cash deposit). Bank cash-deposit fee R111.90 comes off in the monthly fees.', 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('payment-potters-2026-11-06') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 6–7 Nov 2026 (balance R5,850.76): items not already recorded.
  // Renasa debits on the 7th each month (Sep R6,296.61, Oct R5,395.43); this is November's.
  const [f7] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-11-06-to-07'`;
  if (!f7) {
    const exp = [
      ["2026-11-06", "City of Cape Town", "municipal", "Payment on account 231703234", 16000, "EFT", "MUNCIPAL BILL 2026-11-06 R16000",
       "Third City payment this month (R60,000 on 5 Nov, R10,000 and R16,000 on 6 Nov = R86,000), against the Oct 2026 bill and arrears. Keep proof of payment."],
      ["2026-11-06", "David Tippins", "other", "Payment to David Tippins — purpose not shown", 1200, "EFT", "SEND David Tippins 2026-11-06",
       "Say what this was for. Work on the building needs an invoice or signed slip; a personal payment goes to the director's loan account."],
      ["2026-11-07", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 500, "EFT", "DIRECTOR SALARY 2026-11-07 R500",
       "Recorded on the director's loan account until a payroll with PAYE is in place."],
      ["2026-11-07", "Renasa Insurance", "insurance", "Insurance premium, November 2026 (debit order)", 5995.43, "Debit order", "ECIARENASADBNR000252 RF1V7AAF",
       "R600 more than October (R5,395.43). Keep the policy schedule and confirm it covers the building and company assets only."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-11-06-to-07') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 9–19 Nov 2026 (balance R6,037.19): items not already recorded.
  const [f19] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-11-09-to-19'`;
  if (!f19) {
    const inc = [
      ["2026-11-09", "Sevi Marlize", "gym_membership", "Gym membership, November 2026", 800, "EFT", "Sevi Marlize 2026-11-09"],
      ["2026-11-09", "Z Novokoza", "gym_membership", "Gym membership, November 2026", 400, "EFT", "Z NOVOKOZA 2026-11-09"],
      ["2026-11-12", "A Maphanga", "gym_membership", "Gym membership, November 2026", 250, "EFT", "CAPITEC A MAPHANGA"],
      ["2026-11-13", "C Adams", "gym_membership", "Gym membership, November 2026", 400, "EFT", "CAPITEC C ADAMS"],
      ["2026-11-19", "Envorso LLC", "consulting", "Consulting fees — Envorso LLC (SWIFT, net amount received)", 99215.96, "SWIFT", "R026GZDW80 ENVORSO LLC"],
    ];
    for (const [on, payer, cat, desc, amt, method, ref] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE payer = ${payer} AND received_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, created_by)
                        VALUES (${on}, '2026-11', ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, 'bank statement import')`;
    }
    const exp = [
      ["2026-11-11", "Uber One", "personal", "Uber One subscription (US$9.99)", 170.35, "Card", "UBER *ONE ME 485442*7237 09 NOV",
       "Personal subscription — book to the director's loan account."],
      ["2026-11-16", "FNB Life", "insurance", "FNB Life premium (debit order)", 2.42, "Debit order", "FNBLIFE BC20YG59 2026-11-16",
       "Small FNB Life premium. Confirm what it covers; personal cover goes to the director's loan account."],
      ["2026-11-16", "Tracker", "vehicle", "Vehicle tracking subscription", 218.76, "Debit order", "TRACKER 00CLI2644206 W37681",
       "Deductible only for the business share of the vehicle's use (logbook). Keep the Tracker invoice."],
      ["2026-11-18", "Tracker", "vehicle", "Tracker FSP debit (vehicle tracking cover)", 38, "Debit order", "TrackerFSPCLI2644206/M 2026-11-18",
       "Same Tracker client number as the R218.76 debit. Keep the invoice; business share only."],
      ["2026-11-19", "FNB", "bank", "Inward SWIFT commission on Envorso payment", 450, "Bank charge", "#R026GZDW80 INWARD SWIFT COMMISSION",
       "Bank statement is the evidence."],
      ["2026-11-19", "Business Partners", "bond_capital", "Bond payment (MORTGAGE), November 2026 — interest not yet split out", 100000, "EFT", "MORTGAGE 2026-11-19",
       "Recorded as capital until the Business Partners statement shows the interest; move the interest part to Bond interest so it is deducted."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-11-09-to-19') ON CONFLICT DO NOTHING`;
  }
  // Split the November loan payments into interest and capital (Duncan, 19 Nov 2026).
  // Business Partners: the 19 Nov R100,000 is the first payment after tax invoice 000003576083 (25 Oct 2026),
  //   which charged interest R34,733.07 at 12.75% + admin fee R120 + VAT R18; the rest reduces the bond.
  // Kempston: 18.25% a year simple (0.05% a day), capitalised at month-end and on payment; interest
  //   9 Oct – 5 Nov 2026 = R1,518.90 on a balance of R112,282.51 after the 9 Oct payment.
  const [ls] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'loan-splits-2026-11'`;
  if (!ls) {
    await q`UPDATE expenses SET amount = 65128.93, description = 'Bond capital repayment (part of R100,000 paid 19 Nov 2026)',
              notes = 'R100,000 paid 19 Nov less interest R34,733.07 and admin fee R138 (incl. R18 VAT) charged on the 25 Oct 2026 statement.'
            WHERE reference = 'MORTGAGE 2026-11-19' AND amount = 100000`;
    await q`UPDATE expenses SET category = 'vehicle_finance_capital', amount = 38481.10, description = 'Kempston capital repayment (part of R40,000 paid 5 Nov 2026)',
              notes = 'R40,000 less interest R1,518.90 (9 Oct – 5 Nov at 0.05% a day). Not an expense.'
            WHERE reference = 'LOAN REPAYMENT 2026-11-05' AND amount = 40000`;
    const exp = [
      ["2026-11-19", "Business Partners", "bond_interest", "Bond interest at 12.75%, statement 26 Sep – 25 Oct 2026", 34733.07, 0, "BP 000003576083 interest",
       "From Business Partners tax invoice 000003576083 (account 408424), settled by the R100,000 paid 19 Nov. Keep the tax invoice for 5 years."],
      ["2026-11-19", "Business Partners", "bank", "Bond administration fee, 25 Oct 2026 statement", 138, 18, "BP 000003576083 admin fee",
       "R120 + R18 VAT. If Westfleur is VAT-registered the R18 is claimed as input tax; otherwise it is part of the deductible cost."],
      ["2026-11-05", "Kempston Group", "vehicle_finance", "Kempston interest, 9 Oct – 5 Nov 2026 (18.25% a year)", 1518.90, 0, "LOAN REPAYMENT 2026-11-05 interest",
       "Calculated from the loan schedule's rate (0.05% a day). Deductible only for the business share of the cars' use — keep a logbook and the Kempston statement."],
    ];
    for (const [on, sup, cat, desc, amt, vat, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${sup}, ${cat}, ${desc}, ${amt}, ${vat}, 'EFT', ${ref}, ${notes}, 'loan statement split')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('loan-splits-2026-11') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 19–28 Nov 2026 (balance -R7,618.93, account now in overdraft): items not already recorded.
  const [f28] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-11-19-to-28'`;
  if (!f28) {
    const inc = [
      ["2026-11-28", "Erin Barry", "gym_membership", "Gym membership, November 2026", 500, "EFT", "Erin Barry 2026-11-28",
       "Taken as a gym membership (individual, R500). Change the category if it was something else."],
    ];
    for (const [on, payer, cat, desc, amt, method, ref, notes] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE payer = ${payer} AND received_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    const exp = [
      ["2026-11-19", "Business Partners", "bond_capital", "Second bond payment (MORTGAGE), 19 Nov 2026 — interest not yet split out", 2000, "EFT", "MORTGAGE 2026-11-19 R2000",
       "Paid the same day as the R100,000. Recorded as capital until the next Business Partners statement shows how it was applied."],
      ["2026-11-21", "Takealot", "other", "Takealot purchase (card 7237, 19 Nov) — not yet identified", 169, "Card", "Takealot 485442*7237 19 NOV",
       "Same card as the Uber One subscription. Keep the Takealot invoice and say what was bought; personal items go to the director's loan account."],
      ["2026-11-23", "FNB", "bank", "Cash deposit fees", 2525.12, "Bank charge", "#CASH DEPOSIT FEE 2026-11-23",
       "Mostly from the Sweetlips cash deposits (R96,193 on 5 Nov). Bank statement is the evidence. Asking tenants to pay by EFT would avoid this."],
      ["2026-11-25", "Labour", "repairs", "Labour — worker and work not shown", 1000, "EFT", "Labour 2026-11-25",
       "Keep a signed slip or invoice naming the worker, the date and the work done. Regular workers may be employees for PAYE/UIF."],
      ["2026-11-28", "FNB", "bank", "Overdraft facility fee", 5012, "Bank charge", "#FACILITY FEE FOR O/D 2026-11-28 R5012",
       "Fee for the overdraft facility (finance cost). Ask FNB for the facility letter showing what the R5,012 covers."],
      ["2026-11-28", "FNB", "bank", "Overdraft facility fee", 500, "Bank charge", "#FACILITY FEE FOR O/D 2026-11-28 R500",
       "Second overdraft facility fee the same day. Confirm with FNB; ask for a refund if it was charged twice."],
      ["2026-11-28", "HLWES030", "other", "WiFi / internet (HLWES030)", 2500, "EFT", "HLWES030- WIFI 2026-11-28",
       "Keep the supplier invoice and confirm the line serves the centre or the gym; home internet goes to the director's loan account."],
      ["2026-11-28", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 450, "EFT", "DIRECTOR SALARY 2026-11-28 R450",
       "Recorded on the director's loan account until a payroll with PAYE is in place."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-11-19-to-28') ON CONFLICT DO NOTHING`;
  }
  // FNB Non-NCA overdraft contract, applied 28 Nov 2026 (Duncan's screenshot): limit R405,000 at 22.5%,
  // instalment R8,100/month, initiation fee R4,562, monthly service fee R506.27, credit cost multiple 1.24.
  const [od] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-overdraft-contract-2026-11'`;
  if (!od) {
    await q`UPDATE expenses SET description = 'Overdraft facility fee — includes the R4,562 initiation fee',
              notes = 'FNB Non-NCA overdraft: limit R405,000 at 22.5% a year, instalment R8,100/month, initiation fee R4,562, monthly service fee R506.27. R5,012 is R450 more than the initiation fee — ask FNB what the R450 is. Keep the signed overdraft contract. Finance costs of a facility used for the business are deductible.'
            WHERE reference = '#FACILITY FEE FOR O/D 2026-11-28 R5012'`;
    await q`UPDATE expenses SET notes = 'Contract monthly service fee is R506.27, so this R500 may be a pro-rated or separate fee — confirm with FNB. Keep the overdraft contract.'
            WHERE reference = '#FACILITY FEE FOR O/D 2026-11-28 R500'`;
    await q`INSERT INTO data_updates (id) VALUES ('fnb-overdraft-contract-2026-11') ON CONFLICT DO NOTHING`;
  }
  // The HLWES030 WiFi serves the building (Duncan, 28 Nov 2026): move it to Phone & internet.
  const [wf] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'wifi-building-telecom-2026-11'`;
  if (!wf) {
    await q`UPDATE expenses SET category = 'telecom', description = 'WiFi / internet for the building (HLWES030)',
              notes = 'Line serves the building (Duncan, 28 Nov 2026), so fully deductible. Keep the provider invoice showing 25 Wesfleur Circle as the service address.'
            WHERE reference = 'HLWES030- WIFI 2026-11-28'`;
    await q`INSERT INTO data_updates (id) VALUES ('wifi-building-telecom-2026-11') ON CONFLICT DO NOTHING`;
  }
  // Takealot card purchase 28 Nov 2026 19:07, R4,989 — security cameras for the building (Duncan, 28 Nov 2026).
  // From the card notification; NOT yet on an FNB statement. When the statement shows "Takealot 485442*7237 28 NOV"
  // (R4,989), it is this entry — don't record it again.
  const [cam] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'takealot-cameras-2026-11-28'`;
  if (!cam) {
    const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = 'Takealot 485442*7237 2026-11-28 R4989'`;
    if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                      VALUES ('2026-11-28', '2026-11', 'Takealot', 'security', 'Security cameras for the building', 4989, 0, 'Card',
                              'Takealot 485442*7237 2026-11-28 R4989',
                              'Card 485442******7237, 28 Nov 2026 19:07. Keep the Takealot tax invoice listing each item. Items under R7,000 each can be written off in full in the year bought (SARS small-items rule); a single item of R7,000 or more is capital (wear and tear). Not yet on the bank statement — match it there, don''t add it twice.',
                              'card notification')`;
    await q`INSERT INTO data_updates (id) VALUES ('takealot-cameras-2026-11-28') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 30 Nov 2026 (closing balance -R58,578.41, in overdraft): items not already recorded.
  // The R4,562 overdraft initiation fee was charged separately on 30 Nov, so the 28 Nov R5,012 is NOT the initiation fee.
  const [f30] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-11-30'`;
  if (!f30) {
    const pays = [
      ["T Adams%", "2026-11-30", 3500.00, "FNB 30 Nov 2026 — T ADAMS"],
      ["Marebole%", "2026-11-30", 7922.52, "FNB 30 Nov 2026 — MAREBOLE WC OFFICE"],
    ];
    for (const [pat, on, amt, ref] of pays) {
      const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE ${pat} ORDER BY id LIMIT 1`;
      if (!t) continue;
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE tenant_id = ${t.id} AND paid_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${t.id}, ${on}, ${amt}, ${ref}, 'December 2026 rent, paid in advance', 'bank statement import')`;
    }
    const exp = [
      ["2026-11-30", "Business account", "other", "Transfer to BUSINESS ACCOUNT — destination not shown", 1000, "EFT", "BUSINESS ACCOUNT 2026-11-30 R1000",
       "If this went to another of the company's own accounts it is a transfer, not an expense — delete it here. Keep the statement of the receiving account."],
      ["2026-11-30", "FNB", "bank", "Overdraft initiation fee", 4562, "Bank charge", "#FACILITY FEE FOR O/D 2026-11-30 R4562",
       "Initiation fee per the FNB Non-NCA overdraft contract (R4,562). Finance cost of a business facility — deductible. Keep the signed contract."],
      ["2026-11-30", "Business Partners", "bond_capital", "Bond payment (MORTGAGE), 30 Nov 2026 — interest not yet split out", 50000, "EFT", "MORTGAGE 2026-11-30 R50000",
       "Recorded as capital until the next Business Partners statement shows the interest; move the interest part to Bond interest so it is deducted. Paid from the overdraft (22.5%)."],
      ["2026-11-30", "Labour (ASH-034)", "repairs", "Labour — ref ASH-034", 5920, "EFT", "Labour- ASH-034 2026-11-30",
       "Keep the ASH-034 invoice naming the worker or contractor, the work and the unit. If it is an improvement rather than a repair, it is capital. Regular workers may be employees for PAYE/UIF."],
      ["2026-11-30", "Unknown", "fines", "Fine", 900, "EFT", "Fine 2026-11-30 R900",
       "Fines and penalties are never deductible (s23(o) Income Tax Act). Note who issued it and why; a traffic fine on a private trip goes to the director's loan account."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-11', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`UPDATE expenses SET description = 'Overdraft facility fee',
              notes = 'Not the initiation fee — that was charged separately (R4,562 on 30 Nov). Ask FNB what this R5,012 covers and keep their explanation with the overdraft contract. Finance costs of a business facility are deductible.'
            WHERE reference = '#FACILITY FEE FOR O/D 2026-11-28 R5012'`;
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-11-30') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement to 1 Dec 2026 (closing balance -R93,416.72, in overdraft): items not already recorded.
  // Everything to the R900 fine on 30 Nov (balance -R58,578.41) was loaded by 'fnb-2026-11-30'.
  const [f01] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-12-01'`;
  if (!f01) {
    const [jvc] = await q`SELECT id FROM tenants WHERE trading_name ILIKE 'JVC%' ORDER BY id LIMIT 1`;
    if (jvc) {
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE tenant_id = ${jvc.id} AND paid_on = '2026-11-30' AND amount = 7462.91`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${jvc.id}, '2026-11-30', 7462.91, 'FNB 30 Nov 2026 — ABSA BANK Jozephs Attrs',
                                'Paid at the old Year 1 rent (R7,462.91). From Oct 2026 the lease rent is R8,209.20 + R290 operating costs + VAT if registered — short-paying.',
                                'bank statement import')`;
    }
    const inc = [
      ["2026-11-30", "RB Gym", "gym_membership", "Gym membership", 400, "EFT", "RB GYM 2026-11-30", "2026-11"],
      ["2026-11-30", "Keenan Isaacs", "gym_membership", "Gym membership", 250, "EFT", "Keenan Isaacs 2026-11-30", "2026-11"],
      ["2026-12-01", "Ayden Pedro", "gym_membership", "Gym membership, December 2026", 400, "EFT", "Ayden Pedro gym payment 2026-12-01", "2026-12"],
      ["2026-12-01", "E Bowers", "gym_membership", "Gym membership, December 2026", 250, "EFT", "E BOWERS 2026-12-01", "2026-12"],
    ];
    for (const [on, payer, cat, desc, amt, method, ref, period] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE payer = ${payer} AND received_on = ${on} AND amount = ${amt}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, created_by)
                        VALUES (${on}, ${period}, ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, 'bank statement import')`;
    }
    const exp = [
      ["2026-11-30", "Attorney", "professional", "Attorney — eviction", 20000, "EFT", "ATTORNEY- EVICTION 2026-11-30", "2026-11",
       "Legal costs of evicting a tenant to protect rental income are deductible. Keep the attorney's tax invoice naming the tenant and the matter (Merce & Pedros, Shop 8?). Costs recovered from the tenant later are income."],
      ["2026-11-30", "FNB", "bank", "Monthly account fee", 96, "Bank charge", "#MONTHLY ACCOUNT FEE 2026-11-30", "2026-11",
       "Bank statement is the evidence."],
      ["2026-11-30", "FNB", "bank", "Service fees", 162.72, "Bank charge", "#SERVICE FEES 2026-11-30", "2026-11",
       "Bank statement is the evidence."],
      ["2026-12-01", "Unknown", "other", "Transfer labelled 'Loan' — recipient not shown", 20000, "EFT", "Loan 2026-12-01 R20000", "2026-12",
       "Not an expense until identified. A repayment of a company loan is capital (only interest is deductible); money lent to someone is an asset; a payment to the director goes to the loan account. Keep the loan agreement or statement."],
      ["2026-12-01", "Courier", "other", "Courier fees", 1800, "EFT", "Courier fees 2026-12-01", "2026-12",
       "Keep the courier's invoice showing what was sent and why (e.g. eviction papers). Deductible if for the business."],
      ["2026-12-01", "WES003", "other", "Payment to 'ACCOUNT - WES003' — not identified", 1542.50, "EFT", "ACCOUNT - WES003 2026-12-01", "2026-12",
       "Say what account WES003 is and keep its invoice or statement."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, period, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, ${period}, ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-12-01') ON CONFLICT DO NOTHING`;
  }
  // The R20,000 "Loan" on 1 Dec 2026 was a loan made by the company to someone (Duncan, 1 Dec 2026): an asset, not an expense.
  const [lg] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'loan-given-2026-12-01'`;
  if (!lg) {
    await q`UPDATE expenses SET category = 'loan_given', supplier = 'Borrower (name to be added)',
              description = 'Loan made by the company — R20,000 on 1 Dec 2026',
              notes = 'Owed back to the company; not an expense and not deductible. Add the borrower''s name. Keep a signed loan agreement (amount, interest rate, repayment dates) and record repayments as they come in. If the borrower is a shareholder or a relative of one, charge at least the SARS official rate or dividends tax may apply to the interest not charged (s64E(4)).'
            WHERE reference = 'Loan 2026-12-01 R20000'`;
    // "ACCOUNT - WES003" is the accountant (Duncan, 1 Dec 2026).
    await q`UPDATE expenses SET category = 'professional', supplier = 'Accountant (WES003)',
              description = 'Accounting services (account WES003)',
              notes = 'Accounting fees are deductible. Keep the accountant''s tax invoice for account WES003; if they are VAT-registered, claim the input VAT once the company is registered.'
            WHERE reference = 'ACCOUNT - WES003 2026-12-01'`;
    await q`INSERT INTO data_updates (id) VALUES ('loan-given-2026-12-01') ON CONFLICT DO NOTHING`;
  }
  // Borrower of the 1 Dec 2026 R20,000 loan is Esmiralda Louw (Duncan, 1 Dec 2026).
  const [lb] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'loan-given-borrower-2026-12-01'`;
  if (!lb) {
    await q`UPDATE expenses SET supplier = 'Esmiralda Louw',
              description = 'Loan to Esmiralda Louw — R20,000 on 1 Dec 2026'
            WHERE reference = 'Loan 2026-12-01 R20000'`;
    await q`INSERT INTO data_updates (id) VALUES ('loan-given-borrower-2026-12-01') ON CONFLICT DO NOTHING`;
  }
  // Interest on the Esmiralda Louw loan matches the FNB overdraft rate, 22.5% a year (Duncan, 1 Dec 2026).
  const [lr] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'loan-given-rate-2026-12-01'`;
  if (!lr) {
    await q`UPDATE expenses SET description = 'Loan to Esmiralda Louw — R20,000 on 1 Dec 2026 at 22.5% a year',
              notes = 'Owed back to the company; not an expense and not deductible. Interest at 22.5% a year (the FNB overdraft rate) = about R375 a month on R20,000; record each interest payment as Interest received (taxable income) and capital repayments against this loan. Keep a signed loan agreement with the amount, rate and repayment dates. An arm''s-length loan with interest falls under the National Credit Act, which requires the lender to be registered with the NCR — confirm with the accountant.'
            WHERE reference = 'Loan 2026-12-01 R20000'`;
    await q`INSERT INTO data_updates (id) VALUES ('loan-given-rate-2026-12-01') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 1–7 Dec 2026 (closing balance -R269,014.68, in overdraft): items not already recorded.
  // Everything to "ACCOUNT - WES003" on 1 Dec was loaded by 'fnb-2026-12-01'. Left out on purpose:
  //  - Takealot 485442*7237 28 NOV R4,989 = the security cameras already recorded by 'takealot-cameras-2026-11-28'.
  //  - C MATTHEWS +R20,000 on 4 Dec: money paid in by the director's family is a loan to the company, not income.
  //  - Three lines dated 8 Dec with balance 0.00 (Labour R3,300, LOAN REPAYMENT R40,000, DIRECTOR SALARY R1,500): not yet processed.
  // Duplicate check: same reference, or (expenses) same date and amount, or (income/payments) same payer/tenant, date and amount.
  const [f07] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-12-01-to-07'`;
  if (!f07) {
    const pays = [
      ["Potter%", "2026-12-02", 7853.05, "FNB 2 Dec 2026 — POTTERSHOUSE CFM ATLANTIS", "December 2026 rent"],
      ["Kekkel en Kraai%", "2026-12-03", 24286.50, "FNB 3 Dec 2026 — Kekkel en Kraai Atlantis", "December 2026 rent"],
      ["JVC%", "2026-12-03", 806.19, "FNB 3 Dec 2026 — ABSA BANK Jozephs Attrs",
       "Second JVC payment after R7,462.91 on 30 Nov (together R8,269.10). Confirm what it covers against the increased lease rent."],
      ["SA Funerals%", "2026-12-07", 4060.00, "FNB 7 Dec 2026 — ADT CASH DEPO SA FUNIRAL TRUST/ATL",
       "December 2026 rent (cash deposit). November was R4,130 — check the R70 difference. Cash deposits attract bank fees."],
    ];
    for (const [pat, on, amt, ref, note] of pays) {
      const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE ${pat} ORDER BY id LIMIT 1`;
      if (!t) continue;
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE (tenant_id = ${t.id} AND paid_on = ${on} AND amount = ${amt}) OR reference = ${ref}`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${t.id}, ${on}, ${amt}, ${ref}, ${note}, 'bank statement import')`;
    }
    const inc = [
      ["2026-12-01", "J Petersen", "gym_membership", "Gym membership, December 2026", 100, "EFT", "ABSA BANK J.Petersen 2026-12-01",
       "R100 is below the usual fee — taken as a gym payment; change it if it was something else."],
      ["2026-12-01", "Ethan Milton", "gym_membership", "Gym membership, December 2026", 250, "EFT", "Ethan Milton 2026-12-01", null],
      ["2026-12-05", "Sevi Marlize", "gym_membership", "Gym membership, December 2026", 800, "EFT", "Sevi Marlize 2026-12-05", null],
      ["2026-12-07", "Conrad John", "gym_membership", "Gym membership, December 2026", 350, "EFT", "CAPITEC CONRAD JOHN 2026-12-07", null],
    ];
    for (const [on, payer, cat, desc, amt, method, ref, notes] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE (payer = ${payer} AND received_on = ${on} AND amount = ${amt}) OR reference = ${ref}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, notes, created_by)
                        VALUES (${on}, '2026-12', ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    const dl = "Recorded on the director's loan account until a payroll with PAYE is in place.";
    const exp = [
      ["2026-12-01", "Old Mutual", "personal", "Personal insurance policy premium (debit order)", 841.02, "Debit order", "OLD MUTUAL0000D4302C 261201",
       "Personal policy paid from the company account — book to the director's loan account, not a company expense."],
      ["2026-12-01", "Old Mutual", "personal", "Personal insurance policy premium (debit order)", 276.81, "Debit order", "OLD MUTUAL0000D43167 261201",
       "Personal policy paid from the company account — book to the director's loan account, not a company expense."],
      ["2026-12-01", "Sam's Club", "other", "Sam's Club #65 (USD 96.21, card 7237, 29 Nov) — not yet identified", 1737.14, "Card", "SAMS CLUB #65 485442*7237 29 NOV",
       "A US store purchase in dollars. Unless it was for the centre or the gym (keep the receipt), it is personal and goes to the director's loan account. Foreign card purchases attract a high SARS audit risk without receipts."],
      ["2026-12-02", "City of Cape Town", "municipal", "Payment on account 231703234", 80000, "EFT", "MUNCIPAL BILL 2026-12-02",
       "Much more than the R10,000 arrangement instalment — keep the City bill and proof of payment, and check the account balance afterwards."],
      ["2026-12-02", "Unknown", "other", "Transfer labelled 'LOAN' — recipient not shown", 120000, "EFT", "LOAN 2026-12-02 R120000",
       "Not an expense until identified. A repayment of a company loan is capital (only interest is deductible); money lent to someone is an asset; a payment to the director goes to the loan account. Keep the loan agreement or statement. Paid from the overdraft (22.5%)."],
      ["2026-12-02", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 500, "EFT", "DIRECTOR SALARY 2026-12-02 R500", dl],
      ["2026-12-02", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 1000, "EFT", "DIRECTOR SALARY 2026-12-02 R1000", dl],
      ["2026-12-02", "FNB card", "other", "Card purchase — not yet identified", 348.80, "Card", "FNB CARD 8812710185656000 2026-12-02",
       "Find the slip and say what it was for; personal spend goes to the director's loan account."],
      ["2026-12-03", "Scheduled transfer", "other", "Scheduled transfer — recipient not shown", 500, "EFT", "SCHEDULE TRANSFER 2026-12-03 R500",
       "Same as November's scheduled transfers. Identify the recipient; if it went to the director or a personal account, re-categorise as director's loan."],
      ["2026-12-03", "Scheduled transfer", "other", "Scheduled transfer — recipient not shown", 1000, "EFT", "SCHEDULE TRANSFER 2026-12-03 R1000",
       "Same as November's scheduled transfers. Identify the recipient; if it went to the director or a personal account, re-categorise as director's loan."],
      ["2026-12-03", "Gym staff", "wages", "Gym staff salary, December 2026", 8000, "EFT", "Salary- Gym 2026-12-03 R8000",
       "R8,000 vs R6,000 in November — note why. Keep payslips; PAYE/UIF still to be regularised, or SARS can disallow the deduction."],
      ["2026-12-03", "Gym staff", "wages", "Gym staff salary, December 2026", 6000, "EFT", "Salary- Gym 2026-12-03 R6000",
       "Keep payslips; PAYE/UIF still to be regularised, or SARS can disallow the deduction."],
      ["2026-12-03", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 500, "EFT", "DIRECTOR SALARY 2026-12-03 R500", dl],
      ["2026-12-03", "Safety Sign (PayFast)", "other", "Safety signs (PayFast, card 3517)", 315.50, "Card", "PAYFAST*Safety Sign 2026-12-03",
       "Deductible if the signs are for the centre or the gym. Keep the supplier's invoice."],
      ["2026-12-03", "TP German A (PayFast)", "other", "PayFast payment to 'TP German A' — not yet identified", 2100, "Card", "PAYFAST*TP German A 2026-12-03",
       "Say what this was and keep the invoice; personal spend goes to the director's loan account."],
      ["2026-12-07", "Renasa Insurance", "insurance", "Insurance premium, December 2026 (debit order)", 5995.43, "Debit order", "ECIARENASADBNR000252 RF1VEM4L",
       "Building/business cover. Keep the policy schedule; the bank statement proves payment."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref} OR (spent_on = ${on} AND amount = ${amt})`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-12', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-12-01-to-07') ON CONFLICT DO NOTHING`;
  }
  // The R120,000 "LOAN" on 2 Dec 2026 was a loan by the company to relatives (Duncan, 8 Dec 2026): an asset, not an expense.
  const [lrel] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'loan-given-relatives-2026-12-02'`;
  if (!lrel) {
    await q`UPDATE expenses SET category = 'loan_given', supplier = 'Relatives (names to be added)',
              description = 'Loan to relatives — R120,000 on 2 Dec 2026',
              notes = 'Owed back to the company; not an expense and not deductible. Add the borrowers'' names and the interest rate. Keep a signed loan agreement (amount, interest, repayment dates) and record repayments as they come in. If the borrowers are relatives of a shareholder, charge at least the SARS official rate or dividends tax may apply to the interest not charged (s64E(4)). Paid from the overdraft at 22.5%, so charging less than that costs the company money.'
            WHERE reference = 'LOAN 2026-12-02 R120000'`;
    await q`INSERT INTO data_updates (id) VALUES ('loan-given-relatives-2026-12-02') ON CONFLICT DO NOTHING`;
  }
  // C MATTHEWS +R20,000 on 4 Dec 2026 = the relatives repaying part of the R120,000 loan (Duncan, 8 Dec 2026).
  // Recorded as a negative "Loans made by the company" line so the loan nets to R100,000 outstanding; not income.
  const [lrep] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'loan-relatives-repaid-2026-12-04'`;
  if (!lrep) {
    const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = 'C MATTHEWS 2026-12-04 R20000' OR (spent_on = '2026-12-04' AND amount = -20000)`;
    if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                      VALUES ('2026-12-04', '2026-12', 'Relatives (names to be added)', 'loan_given',
                              'Repayment received on the R120,000 loan to relatives (C Matthews) — R100,000 still owed', -20000, 0, 'EFT',
                              'C MATTHEWS 2026-12-04 R20000',
                              'Capital repaid, so not income. If any part of it was interest, split that out as Interest received (taxable). Keep a schedule of the loan balance with the loan agreement.',
                              'bank statement import')`;
    await q`INSERT INTO data_updates (id) VALUES ('loan-relatives-repaid-2026-12-04') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 8–9 Dec 2026 (closing balance -R218,284.67, in overdraft): items not already recorded.
  // Everything to the Renasa debit order on 7 Dec was loaded by earlier batches.
  // Kempston: same method as 'loan-splits-2026-11' (0.05% a day, capitalised at month-end and on payment).
  //   Balance after 5 Nov payment R73,801.41; 5–30 Nov interest R922.52 → R74,723.93; 30 Nov–8 Dec R298.90.
  //   Interest R1,221.42, capital R38,778.58, balance after payment R35,022.83.
  const [f09] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-12-08-to-09'`;
  if (!f09) {
    const pays = [
      ["Something Meaty%", "2026-12-09", 69033.00, "FNB 9 Dec 2026 — CASH DEPOSIT CAPEGATE SWEET LIPS",
       "December 2026 rent (Sweetlips cash deposit). Larger of the two taken as Shop 1, as in November — confirm the split. Cash deposits attract bank fees."],
      ["Visfabriek%", "2026-12-09", 28685.60, "FNB 9 Dec 2026 — CASH DEPOSIT CAPEGATE SWEET LIPS (2)",
       "December 2026 rent (Sweetlips cash deposit). Smaller of the two taken as Shop 3, as in November — confirm the split. Cash deposits attract bank fees."],
    ];
    for (const [pat, on, amt, ref, note] of pays) {
      const [t] = await q`SELECT id FROM tenants WHERE trading_name ILIKE ${pat} ORDER BY id LIMIT 1`;
      if (!t) continue;
      const [dup] = await q`SELECT 1 AS x FROM payments WHERE (tenant_id = ${t.id} AND paid_on = ${on} AND amount = ${amt}) OR reference = ${ref}`;
      if (!dup) await q`INSERT INTO payments (tenant_id, paid_on, amount, reference, note, created_by)
                        VALUES (${t.id}, ${on}, ${amt}, ${ref}, ${note}, 'bank statement import')`;
    }
    const dl = "Recorded on the director's loan account until a payroll with PAYE is in place.";
    const exp = [
      ["2026-12-08", "GoDaddy", "software", "GoDaddy domain/hosting (card 7237, 4 Dec)", 188.59, "Card", "GODADDY#7051 485442*7237 04 DEC",
       "Deductible if the domain or hosting is for the centre or the gym. Download the GoDaddy receipt from the account; a foreign supplier's receipt shows no SA VAT."],
      ["2026-12-08", "Labour", "repairs", "Labour — worker and work not shown", 3300, "EFT", "Labour 2026-12-08 R3300",
       "Keep a signed slip or invoice naming the worker, the date, the work and the unit. If it is an improvement rather than a repair, it is capital. Regular workers may be employees for PAYE/UIF."],
      ["2026-12-08", "Kempston Group", "vehicle_finance_capital", "Kempston capital repayment (part of R40,000 paid 8 Dec 2026)", 38778.58, "EFT", "LOAN REPAYMENT 2026-12-08",
       "R40,000 less interest R1,221.42 (5 Nov – 8 Dec at 0.05% a day, capitalised 30 Nov). Not an expense. Balance after payment about R35,022.83 — check against the Kempston statement."],
      ["2026-12-08", "Kempston Group", "vehicle_finance", "Kempston interest, 5 Nov – 8 Dec 2026 (18.25% a year)", 1221.42, "EFT", "LOAN REPAYMENT 2026-12-08 interest",
       "Calculated from the loan schedule's rate (0.05% a day). Deductible only for the business share of the cars' use — keep a logbook and the Kempston statement. Paid from the overdraft (22.5%)."],
      ["2026-12-08", "Director", "director_loan", "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings", 1500, "EFT", "DIRECTOR SALARY 2026-12-08 R1500", dl],
      ["2026-12-08", "Transfer to credit", "other", "TRANSFER TO CREDIT — destination not shown", 2000, "EFT", "TRANSFER TO CREDIT 2026-12-08 R2000",
       "Probably a payment to a credit card. Paying a card is not an expense — the purchases on the card are. If it is the company's card, delete this line and record the card statement's items; if it is a personal card, re-categorise as director's loan."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref} OR (spent_on = ${on} AND amount = ${amt})`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-12', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-12-08-to-09') ON CONFLICT DO NOTHING`;
  }
  // The two Sweetlips deposits of 9 Dec 2026 were allocated the wrong way round. Since the 74861 electricity
  // moved to Shop 3, Visfabriek's invoice is the large one (INV0000468, R69,032.94) and Something Meaty's the
  // small one (INV0000470, R28,685.60): each deposit matches the other shop's invoice. Swap them.
  const [sw] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'sweetlips-split-2026-12-09'`;
  if (!sw) {
    const [sm] = await q`SELECT id FROM tenants WHERE trading_name ILIKE 'Something Meaty%' ORDER BY id LIMIT 1`;
    const [vf] = await q`SELECT id FROM tenants WHERE trading_name ILIKE 'Visfabriek%' ORDER BY id LIMIT 1`;
    if (sm && vf) {
      const fix = "Re-allocated 11 Dec 2026: matches this shop's December invoice; the import had the two Sweetlips deposits swapped.";
      await q`UPDATE payments SET tenant_id = ${vf.id}, note = ${fix}
              WHERE reference = 'FNB 9 Dec 2026 — CASH DEPOSIT CAPEGATE SWEET LIPS' AND paid_on = '2026-12-09' AND amount = 69033.00`;
      await q`UPDATE payments SET tenant_id = ${sm.id}, note = ${fix}
              WHERE reference = 'FNB 9 Dec 2026 — CASH DEPOSIT CAPEGATE SWEET LIPS (2)' AND paid_on = '2026-12-09' AND amount = 28685.60`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('sweetlips-split-2026-12-09') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 9–15 Dec 2026 (closing balance -R220,036.25, in overdraft): items not already recorded.
  // Everything to the two Sweetlips cash deposits on 9 Dec was loaded by 'fnb-2026-12-08-to-09'.
  // Left out on purpose: DIRECTOR SALARY R1,000 dated 17 Dec with balance 0.00 (not yet processed).
  // Duplicate check is by reference only, because 15 Dec has two R500 director transfers on the same day.
  const [f15] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-12-09-to-15'`;
  if (!f15) {
    const inc = [
      ["2026-12-09", "C Titus", "gym_membership", "Gym membership, December 2026", 100, "EFT", "CAPITEC C TITUS 2026-12-09",
       "R100 is below the usual fee — taken as a gym payment; change it if it was something else."],
      ["2026-12-12", "L Schwartz", "gym_membership", "Gym membership, December 2026", 100, "EFT", "CAPITEC L SCHWARTZ 2026-12-12",
       "Paid R500 in November; R100 may be a part-payment — confirm."],
      ["2026-12-15", "Rebel Fitness", "gym_cash", "Gym cash takings deposited", 7000, "Cash deposit", "ADT CASH DEPO ATLANTIS REBEL FITNESS 2026-12-15",
       "Keep the cash-up sheets behind this deposit. The company's gym trading ends 31 Dec 2026 — close out all cash takings into this account by then."],
    ];
    for (const [on, payer, cat, desc, amt, method, ref, notes] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, notes, created_by)
                        VALUES (${on}, '2026-12', ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    const dl = "Recorded on the director's loan account until a payroll with PAYE is in place.";
    const ds = "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings";
    const exp = [
      ["2026-12-09", "Director", "director_loan", ds, 1500, "EFT", "DIRECTOR SALARY 2026-12-09 R1500", dl],
      ["2026-12-11", "Tracker", "vehicle", "Vehicle tracking subscription", 218.76, "Debit order", "TRACKER 00CLI2644206 BE8930",
       "Deductible only for the business share of the vehicle's use (logbook). Keep the Tracker invoice."],
      ["2026-12-11", "Uber One", "personal", "Uber One subscription (US$9.99, card 7237, 9 Dec)", 179.52, "Card", "UBER *ONE ME 485442*7237 09 DEC",
       "Personal subscription, as in November — book to the director's loan account."],
      ["2026-12-12", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-12 R500", dl],
      ["2026-12-12", "Director", "director_loan", ds, 5000, "EFT", "DIRECTOR SALARY 2026-12-12 R5000",
       dl + " Larger than the usual transfers and paid from the overdraft (22.5%)."],
      ["2026-12-14", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-14 R500", dl],
      ["2026-12-14", "FNB", "bank", "Branch coin deposit fee", 7.90, "Bank charge", "#BRNCH_CDF_COIN_FEE 2026-12-14", null],
      ["2026-12-15", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-15 R500 (1)", dl],
      ["2026-12-15", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-15 R500 (2)", dl],
      ["2026-12-15", "FNB", "bank", "International payment fee on the GoDaddy R188.59 card purchase", 4.71, "Bank charge", "#INT PYMT FEE-188.59 GODA 2026-12-15",
       "Follows the GoDaddy charge: deductible on the same basis as it."],
      ["2026-12-15", "FNB Life", "insurance", "FNB Life premium (debit order)", 2.69, "Debit order", "FNBLIFE BC20YG59 2026-12-15",
       "R2.42 in November. Check what this cover is; if it is personal life cover, book to the director's loan account."],
      ["2026-12-15", "Tracker", "vehicle", "Tracker FSP debit (vehicle tracking cover)", 38, "Debit order", "TrackerFSPCLI2644206/M 2026-12-15",
       "Same Tracker client number as the R218.76 debit. Keep the invoice; business share only."],
    ];
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (!dup) await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
                        VALUES (${on}, '2026-12', ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-12-09-to-15') ON CONFLICT DO NOTHING`;
  }
  // FNB 63008524414 statement, 17–23 Dec 2026 (closing balance -R262,053.57, in overdraft): items not already recorded.
  // Everything to the TrackerFSP debit on 15 Dec (balance -R220,036.25) was loaded by 'fnb-2026-12-09-to-15'.
  // The R5,012 overdraft fee reversal and a R0.50 fee were posted after 17 Dec but back-dated by FNB to 28 Nov,
  // so they are recorded in November, where the original R5,012 fee is.
  // Duplicate check: same reference, or an entry typed in by hand with the same date and amount. Each hand-typed
  // entry can only account for one statement line, because several director transfers share a date and amount.
  const [f23] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'fnb-2026-12-17-to-23'`;
  if (!f23) {
    const inc = [
      ["2026-12-17", "Envorso LLC", "consulting", "Consulting fees — Envorso LLC (SWIFT, net amount received)", 101290.62, "SWIFT", "R026FLTX90 ENVORSO LLC",
       "Keep the invoice to Envorso, the consulting contract and FNB's SWIFT advice showing the dollar amount and exchange rate."],
      ["2026-12-18", "J Petersen", "gym_membership", "Gym membership, December 2026", 100, "EFT", "ABSA BANK J.Petersen 2026-12-18",
       "Second R100 this month (also paid R100 on 1 Dec) — taken as a gym payment; change it if it was something else."],
      ["2026-12-19", "L Schwartz", "gym_membership", "Gym membership, December 2026", 150, "EFT", "CAPITEC L SCHWARTZ 2026-12-19",
       "With the R100 on 12 Dec, R250 paid for December."],
    ];
    const usedInc = new Set();
    for (const [on, payer, cat, desc, amt, method, ref, notes] of inc) {
      const [dup] = await q`SELECT 1 AS x FROM income WHERE reference = ${ref}`;
      if (dup) continue;
      const typed = await q`SELECT id FROM income WHERE received_on = ${on} AND amount = ${amt} AND created_by IS DISTINCT FROM 'bank statement import' ORDER BY id`;
      const match = typed.find((r) => !usedInc.has(r.id));
      if (match) { usedInc.add(match.id); continue; }
      await q`INSERT INTO income (received_on, period, payer, category, description, amount, method, reference, notes, created_by)
              VALUES (${on}, '2026-12', ${payer}, ${cat}, ${desc}, ${amt}, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    const dl = "Recorded on the director's loan account until a payroll with PAYE is in place.";
    const ds = "Transfer labelled DIRECTOR SALARY — no payroll/PAYE, so drawings";
    const est = "The reference looks like an estimate (quote) number. An estimate is not enough for SARS: get the supplier's tax invoice, then add the supplier and the right category.";
    const exp = [
      ["2026-11-28", "FNB", "bank", "Overdraft facility fee reversed by FNB", -5012, "Bank charge", "#REV O/D FACILITY FEE 2026-11-28 R5012",
       "Refund of the R5,012 fee charged on 28 Nov, so the two cancel out. Posted in December but dated 28 Nov by FNB."],
      ["2026-11-28", "FNB", "bank", "Overdraft facility fee (difference after the reversal)", 0.50, "Bank charge", "#FACILITY FEE FOR O/D 2026-11-28 R0.50",
       "With the R500 charged on 28 Nov, the facility fee comes to R500.50. Posted in December but dated 28 Nov by FNB."],
      ["2026-12-17", "Director", "director_loan", ds, 1000, "EFT", "DIRECTOR SALARY 2026-12-17 R1000 (1)", dl],
      ["2026-12-17", "Director", "director_loan", ds, 1000, "EFT", "DIRECTOR SALARY 2026-12-17 R1000 (2)", dl],
      ["2026-12-17", "FNB", "bank", "Inward SWIFT commission on Envorso payment", 450, "Bank charge", "#R026FLTX90 INWARD SWIFT COMMISSION",
       "Bank statement is the evidence."],
      ["2026-12-17", "Business Partners", "bond_capital", "Bond payment (MORTGAGE), 17 Dec 2026 — interest not yet split out", 101000, "EFT", "MORTGAGE 2026-12-17 R101000",
       "Recorded as capital until the interest is split out using the Business Partners statement; move the interest part to Bond interest so it is deducted."],
      ["2026-12-18", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-18 R500", dl],
      ["2026-12-18", "Director", "director_loan", ds, 300, "EFT", "DIRECTOR SALARY 2026-12-18 R300", dl],
      ["2026-12-18", "Hard drive", "other", "Hard drive — supplier not shown", 3500, "EFT", "Hard drive 2026-12-18 R3500",
       "Say what it is for (e.g. the security cameras or the office) and keep the tax invoice. Under R7,000, so it can be written off in full this year if used for the business; if personal, it goes to the director's loan account."],
      ["2026-12-19", "Director", "director_loan", ds, 2000, "EFT", "DIRECTOR SALARY 2026-12-19 R2000", dl],
      ["2026-12-19", "Unknown (loan)", "loan_given", "Transfer labelled 'Loan' — recipient to be confirmed", 15000, "EFT", "Loan 2026-12-19 R15000",
       "Provisionally recorded as a loan made by the company, like the two earlier 'Loan' transfers in December; not an expense either way. Confirm who received it. If it repaid a lender, move the capital to the matching loan category and any interest to an interest category. If it was lent, keep a signed loan agreement (amount, interest rate, repayment dates). Paid from the overdraft (22.5%)."],
      ["2026-12-21", "Director", "director_loan", ds, 5000, "EFT", "DIRECTOR SALARY 2026-12-21 R5000", dl],
      ["2026-12-21", "Director", "director_loan", ds, 1500, "EFT", "DIRECTOR SALARY 2026-12-21 R1500", dl],
      ["2026-12-21", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-21 R500 (1)", dl],
      ["2026-12-21", "Director", "director_loan", ds, 500, "EFT", "DIRECTOR SALARY 2026-12-21 R500 (2)", dl],
      ["2026-12-22", "Director", "director_loan", ds, 1000, "EFT", "DIRECTOR SALARY 2026-12-22 R1000 (1)", dl],
      ["2026-12-22", "Director", "director_loan", ds, 1000, "EFT", "DIRECTOR SALARY 2026-12-22 R1000 (2)", dl],
      ["2026-12-22", "Keystone Locksmith", "repairs", "Locksmith — unit and work not shown", 1500, "EFT", "Keystone locksmith 2026-12-22 R1500",
       "Deductible if the work was at the centre or the gym. Keep the invoice showing the unit and the work done."],
      ["2026-12-22", "Director", "director_loan", ds, 300, "EFT", "DIRECTOR SALARY 2026-12-22 R300", dl],
      ["2026-12-22", "Director", "director_loan", ds, 200, "EFT", "DIRECTOR SALARY 2026-12-22 R200", dl],
      ["2026-12-23", "Unknown (N28)", "other", "Payment referenced 'N28' — not yet identified", 1700, "EFT", "N28 2026-12-23 R1700",
       "Say who was paid and for what, and keep the invoice; personal spend goes to the director's loan account."],
      ["2026-12-23", "Unknown (Est#67474)", "other", "Payment on Est#67474 — supplier not shown", 3242.65, "EFT", "Est#67474 2026-12-23", est],
      ["2026-12-23", "Unknown (Est#67475)", "other", "Payment on Est#67475 — supplier not shown", 1624.95, "EFT", "Est#67475 2026-12-23", est],
      ["2026-12-23", "FNB", "bank", "Overdraft interest, December 2026", 3394.06, "Bank charge", "INT ON DEBIT BALANCE 2026-12-23",
       "Bank statement is the evidence. Interest is deductible only to the extent the overdraft funded the business; the share that funded loans to relatives and director drawings may be disallowed — ask the accountant to apportion it."],
      ["2026-12-23", "FNB", "bank", "Cash deposit fees", 2357.78, "Bank charge", "#CASH DEPOSIT FEE 2026-12-23",
       "Mostly from the Sweetlips cash deposits (R97,718.60 on 9 Dec). Bank statement is the evidence. Asking tenants to pay by EFT would avoid this."],
    ];
    const usedExp = new Set();
    for (const [on, sup, cat, desc, amt, method, ref, notes] of exp) {
      const [dup] = await q`SELECT 1 AS x FROM expenses WHERE reference = ${ref}`;
      if (dup) continue;
      const typed = await q`SELECT id FROM expenses WHERE spent_on = ${on} AND amount = ${amt} AND created_by IS DISTINCT FROM 'bank statement import' ORDER BY id`;
      const match = typed.find((r) => !usedExp.has(r.id));
      if (match) { usedExp.add(match.id); continue; }
      await q`INSERT INTO expenses (spent_on, period, supplier, category, description, amount, vat, method, reference, notes, created_by)
              VALUES (${on}, ${on.slice(0, 7)}, ${sup}, ${cat}, ${desc}, ${amt}, 0, ${method}, ${ref}, ${notes}, 'bank statement import')`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('fnb-2026-12-17-to-23') ON CONFLICT DO NOTHING`;
  }
  // The R1,624.95 paid on 23 Dec 2026 (bank ref Est#67475) was electrical cable from Da Lie Roy Building Supplies
  // (Duncan's photo of their estimate, 23 Dec 2026; the paper says 67476). Skipped if the entry was already edited by hand.
  const [dlr] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'da-lie-roy-cable-2026-12-23'`;
  if (!dlr) {
    await q`UPDATE expenses SET supplier = 'Da Lie Roy Building Supplies', category = 'repairs',
              description = 'Electrical cable: flat twin & earth 6mm, qty 25',
              notes = 'Matched by amount and date to their estimate 67476 (the bank reference says 67475). R1,413.00 + R211.95 VAT; supplier VAT no. 4580262311. The paper is an estimate marked "This is not a VAT Invoice": get the tax invoice, made out to Westfleur Centre (Pty) Ltd, then fill in the VAT. Say which unit and job it was for: a repair is deductible now, a new installation is capital.'
            WHERE reference = 'Est#67475 2026-12-23' AND supplier = 'Unknown (Est#67475)'`;
    await q`INSERT INTO data_updates (id) VALUES ('da-lie-roy-cable-2026-12-23') ON CONFLICT DO NOTHING`;
  }
  // The R3,242.65 paid on 23 Dec 2026 (Est#67474) was materials to repair the apartment (Duncan, 23 Dec 2026).
  const [dla] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'da-lie-roy-apartment-2026-12-23'`;
  if (!dla) {
    await q`UPDATE expenses SET supplier = 'Da Lie Roy Building Supplies', category = 'repairs', unit_code = 'Apt',
              description = 'Apartment repairs: white enamel paint 20L, 5 LED batten lamps, paint tray set, 6 bags plaster sand, 2 toilet seats, cement 50kg',
              notes = 'Estimate 67474: R2,819.70 + R422.95 VAT; supplier VAT no. 4580262311. The paper is an estimate marked "This is not a VAT Invoice": get the tax invoice, made out to Westfleur Centre (Pty) Ltd. Keep before/after photos: SARS may query repairs done before the apartment is first let. The VAT is not claimable even once registered, because letting a home is VAT-exempt.'
            WHERE reference = 'Est#67474 2026-12-23' AND supplier = 'Unknown (Est#67474)'`;
    await q`INSERT INTO data_updates (id) VALUES ('da-lie-roy-apartment-2026-12-23') ON CONFLICT DO NOTHING`;
  }
  // The first version of that update used 'Apartment'; the unit's code is 'Apt'.
  await q`UPDATE expenses SET unit_code = 'Apt' WHERE reference = 'Est#67474 2026-12-23' AND unit_code = 'Apartment'`;
  // The R1,500 "Keystone locksmith" payment on 22 Dec 2026 was The Keyzone, changing the apartment's locks (Duncan's
  // photo of the slip, 23 Dec 2026). The slip totals R1,325; the amount stays at the R1,500 the bank paid.
  const [kz] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'keyzone-apartment-locks-2026-12-22'`;
  if (!kz) {
    await q`UPDATE expenses SET supplier = 'The Keyzone', unit_code = 'Apt',
              description = 'Changing locks on the apartment: padlock, lockset, patio locks, call-out and labour',
              notes = 'Slip dated 22 Dec 2026, stamped PAID: padlock R180, lockset R175, patio locks R320, call-out and labour R650 = R1,325. The bank paid R1,500 (ref "Keystone locksmith"), R175 more than the slip: get a corrected slip or a refund. No supplier VAT number or VAT amount is shown, so no VAT is recorded; VAT on the apartment is not claimable anyway, because letting a home is VAT-exempt.'
            WHERE reference = 'Keystone locksmith 2026-12-22 R1500' AND supplier = 'Keystone Locksmith'`;
    await q`INSERT INTO data_updates (id) VALUES ('keyzone-apartment-locks-2026-12-22') ON CONFLICT DO NOTHING`;
  }
  // Balance adjustments: amounts waived or written off on a tenant's account (negative reduces what they owe).
  await q`CREATE TABLE IF NOT EXISTS balance_adjustments (
    id SERIAL PRIMARY KEY,
    tenant_id INT NOT NULL REFERENCES tenants(id),
    period TEXT NOT NULL,
    amount NUMERIC(12,2) NOT NULL,
    reason TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  // Waive everything owed up to and including November 2026, except Merce & Pedros (Duncan, 6 Nov 2026):
  // invoices are enforced from December 2026. Credits (overpayments) are left alone.
  // Claim the update atomically so two instances starting together can't both apply it.
  const wv = await q`SELECT 1 AS x FROM data_updates WHERE id = 'waive-balances-to-2026-11'`;
  const claimed = wv.length ? [] : await q`INSERT INTO data_updates (id) VALUES ('waive-balances-to-2026-11') ON CONFLICT DO NOTHING RETURNING id`;
  if (claimed.length) {
    const P = "2026-11";
    const owing = await q`
      WITH inv AS (
        SELECT tenant_id, SUM(total)::float AS t FROM invoices
        WHERE status = 'issued' AND period <= ${P} GROUP BY tenant_id
      ), dr AS (
        SELECT d.tenant_id, d.total::float AS t FROM invoices d
        WHERE d.status = 'draft' AND d.kind = 'invoice' AND d.period = ${P}
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.tenant_id = d.tenant_id AND i.period = ${P} AND i.status = 'issued')
      ), pay AS (
        SELECT tenant_id, SUM(amount)::float AS t FROM payments
        WHERE COALESCE(period, substr(paid_on, 1, 7)) <= ${P} GROUP BY tenant_id
      ), adj AS (
        SELECT tenant_id, SUM(amount)::float AS t FROM balance_adjustments WHERE period <= ${P} GROUP BY tenant_id
      )
      SELECT t.id, t.trading_name,
             ROUND((COALESCE(inv.t,0) + COALESCE(dr.t,0) - COALESCE(pay.t,0) + COALESCE(adj.t,0))::numeric, 2)::float AS due
      FROM tenants t
      LEFT JOIN inv ON inv.tenant_id = t.id LEFT JOIN dr ON dr.tenant_id = t.id
      LEFT JOIN pay ON pay.tenant_id = t.id LEFT JOIN adj ON adj.tenant_id = t.id
      WHERE t.trading_name NOT ILIKE 'Merce%'`;
    for (const o of owing) {
      if (!(o.due > 0)) continue;
      const [had] = await q`SELECT 1 AS x FROM balance_adjustments WHERE tenant_id = ${o.id} AND period = ${P} AND created_by = 'Duncan' AND reason LIKE 'Balance to November 2026 waived%'`;
      if (had) continue;
      await q`INSERT INTO balance_adjustments (tenant_id, period, amount, reason, created_by)
              VALUES (${o.id}, ${P}, ${-o.due}, 'Balance to November 2026 waived — invoices enforced from December 2026 (Duncan, 6 Nov 2026)', 'Duncan')`;
      await q`INSERT INTO tenant_events (tenant_id, event_date, kind, text)
              VALUES (${o.id}, '2026-11-06', 'Note', ${`Balance of R${o.due.toFixed(2)} owing to November 2026 waived; invoices enforced from December 2026.`})`;
    }
  }
  // If the waiver was applied twice by instances starting together, keep only the first entry per tenant.
  await q`DELETE FROM balance_adjustments a USING balance_adjustments b
          WHERE a.tenant_id = b.tenant_id AND a.period = b.period AND a.reason = b.reason
            AND a.reason LIKE 'Balance to November 2026 waived%' AND a.id > b.id`;
  await q`DELETE FROM tenant_events a USING tenant_events b
          WHERE a.tenant_id = b.tenant_id AND a.text = b.text AND a.text LIKE '%owing to November 2026 waived%' AND a.id > b.id`;
  // City main water meter ZXM003: readings from the City bills of 25 Sep 2026 (500018270960) and
  // 23 Oct 2026 (240010083074). Period = the invoice month the bill is recovered on (Oct bill -> 2026-11).
  const [mm] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'city-main-meter-zxm003-2026'`;
  if (!mm) {
    const [main] = await q`SELECT id FROM meters WHERE is_main AND type = 'water' ORDER BY id LIMIT 1`;
    if (main) {
      await q`UPDATE meters SET meter_no = 'ZXM003' WHERE id = ${main.id} AND meter_no IS NULL`;
      for (const [period, reading, readOn, note] of [
        ["2026-09", 17290, "2026-08-20", "City bill 500018270960 (25 Sep 2026): previous reading, actual"],
        ["2026-10", 17370, "2026-09-18", "City bill 500018270960 (25 Sep 2026): 80 kL, 21 Aug – 18 Sep, actual"],
        ["2026-11", 17480, "2026-10-19", "City bill 240010083074 (23 Oct 2026): 110 kL, 19 Sep – 19 Oct, actual"],
      ]) {
        await q`INSERT INTO readings (meter_id, period, reading, read_on, read_by, note)
                VALUES (${main.id}, ${period}, ${reading}, ${readOn}, 'City of Cape Town', ${note})
                ON CONFLICT (meter_id, period) DO NOTHING`;
      }
    }
    await q`INSERT INTO data_updates (id) VALUES ('city-main-meter-zxm003-2026') ON CONFLICT DO NOTHING`;
  }
  // The account has two City water meters: ZXM003 (20 mm, feeds the sub-metered shops) and C-XJK3343
  // (25 mm, shared by Shops 5, 6, 9 and T Adams, split by area). Readings from the Sep and Oct 2026 bills.
  const [m2] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'city-main-meter-c-xjk3343-2026'`;
  if (!m2) {
    await q`UPDATE meters SET name = 'City main meter ZXM003 (20 mm)' WHERE is_main AND type = 'water' AND meter_no = 'ZXM003'`;
    let [m] = await q`SELECT id FROM meters WHERE type = 'water' AND meter_no = 'C-XJK3343'`;
    if (!m) {
      const [ref] = await q`SELECT sort FROM meters WHERE is_main AND type = 'water' AND meter_no = 'ZXM003'`;
      [m] = await q`INSERT INTO meters (name, shop, tenant, type, meter_no, is_main, recharge, sort)
                    VALUES ('City main meter C-XJK3343 (25 mm)', 'Main', 'Westfleur Centre (City bill) — Shops 5, 6, 7, 9',
                            'water', 'C-XJK3343', true, false, ${ref ? ref.sort : 0})
                    RETURNING id`;
    }
    for (const [period, readOn, note] of [
      ["2026-09", "2026-08-20", "City bill 500018270960 (25 Sep 2026): previous reading, actual"],
      ["2026-10", "2026-09-18", "City bill 500018270960 (25 Sep 2026): 0 kL, 21 Aug – 18 Sep, actual"],
      ["2026-11", "2026-10-19", "City bill 240010083074 (23 Oct 2026): 0 kL, 19 Sep – 19 Oct, actual"],
    ]) {
      await q`INSERT INTO readings (meter_id, period, reading, read_on, read_by, note)
              VALUES (${m.id}, ${period}, 40, ${readOn}, 'City of Cape Town', ${note})
              ON CONFLICT (meter_id, period) DO NOTHING`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('city-main-meter-c-xjk3343-2026') ON CONFLICT DO NOTHING`;
  }
  // Unit areas implied by the refuse/sewerage split on the Nov 2026 invoices, where no lease gives one.
  const [areas] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'unit-areas-from-invoices'`;
  if (!areas) {
    for (const [code, a] of [["4", 62], ["8", 89], ["9", 17], ["10", 100]]) {
      await q`UPDATE units SET area_m2 = ${a} WHERE code = ${code} AND area_m2 IS NULL`;
    }
    await q`INSERT INTO data_updates (id) VALUES ('unit-areas-from-invoices') ON CONFLICT DO NOTHING`;
  }
  // Duncan, 15 Dec 2026: from 1 Jan 2027 the gym is let to Sams Fitness Club, and its water meter is recharged
  // to the tenant (lease clause 9.1(b): water used plus the City's sewerage on it). Electricity is prepaid.
  const [gymWater] = await q`SELECT 1 AS x FROM data_updates WHERE id = 'gym-water-recharged-2027'`;
  if (!gymWater) {
    await q`UPDATE meters SET recharge = true, active = true, tenant = 'Rebel Fitness (Sams Fitness Club)',
              name = 'Gym water (recharged to Sams Fitness Club from 1 Jan 2027)'
            WHERE shop = 'Gym' AND type = 'water' AND NOT is_main`;
    await q`INSERT INTO data_updates (id) VALUES ('gym-water-recharged-2027') ON CONFLICT DO NOTHING`;
  }
}
