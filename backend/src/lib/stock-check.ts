// ── Daily Stock Check: loading, saving, charging (Bright, 2 Dec 2026) ───────
// Rules: stock-check-rules.ts (the day) and stock-paste-match.ts (reading a
// paste). The system's numbers are never sent before her first paste of the
// day for a hub, so she counts instead of copying them.

import { supabase } from "./supabase.js";
import { logger } from "./logger.js";
import { BonusError, bonusPersonFor, bonusSettingsFor } from "./logistics-bonus.js";
import { addDays, isWorkingDay, lagosDay, weekStartOf, type BonusSettings } from "./logistics-bonus-rules.js";
import { hubDay, type HubDay, type StockCheckSettings } from "./stock-check-rules.js";
import { differences, phraseKey, readPaste, type CountLine, type Difference, type ReadLine } from "./stock-paste-match.js";
import { copiedCounts } from "./stock-check-copied.js";
import { finePauseMessage, finePauseOn, finesPausedOn } from "./fine-pause.js";

const PAGE = 1000;

const checkSettings = (s: BonusSettings): StockCheckSettings => ({
  hour: s.stockCheckHour, fixMinutes: s.stockCheckFixMinutes, amount: s.stockCheckAmount, from: s.stockCheckFrom,
  workingDays: s.workingDays, daysOff: s.daysOff
});

// ── Hubs and stock ──────────────────────────────────────────────────────────

type Hub = { id: string; agentId: string; agentName: string; state: string; name: string; branchId: string; phone: string | null; held: CountLine[] };

async function productNames(orgId: string) {
  const { data, error } = await supabase.from("products").select("id, name, sku, active, branch_id").eq("org_id", orgId).limit(2000);
  if (error) throw error;
  return (data ?? []) as Array<{ id: string; name: string; sku: string | null; active: boolean | null; branch_id: string | null }>;
}

/** Every active hub with stock now, plus any hub named in `alsoIds` (pasted today). */
async function hubsWithStock(orgId: string, alsoIds: string[] = []): Promise<Hub[]> {
  const stock: Array<{ agent_location_id: string; product_id: string; quantity: number }> = [];
  for (let page = 0; page < 50; page += 1) {
    const { data, error } = await supabase.from("agent_location_stock").select("agent_location_id, product_id, quantity")
      .eq("org_id", orgId).gt("quantity", 0).order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    stock.push(...((data ?? []) as any[]));
    if ((data ?? []).length < PAGE) break;
  }
  const ids = Array.from(new Set([...stock.map((row) => row.agent_location_id), ...alsoIds]));
  if (ids.length === 0) return [];
  const locations: any[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from("agent_locations").select("id, agent_id, state, name, active, branch_id").eq("org_id", orgId).in("id", ids.slice(i, i + 200));
    if (error) throw error;
    locations.push(...(data ?? []));
  }
  const agentIds = Array.from(new Set(locations.map((row) => String(row.agent_id))));
  const agents = new Map<string, any>();
  for (let i = 0; i < agentIds.length; i += 200) {
    const { data, error } = await supabase.from("agents").select("id, name, phone, whatsapp_phone").eq("org_id", orgId).in("id", agentIds.slice(i, i + 200));
    if (error) throw error;
    for (const row of (data ?? []) as any[]) agents.set(String(row.id), row);
  }
  const names = new Map((await productNames(orgId)).map((row) => [row.id, row.name]));
  const heldBy = new Map<string, CountLine[]>();
  for (const row of stock) {
    const list = heldBy.get(row.agent_location_id) ?? [];
    list.push({ productId: row.product_id, productName: names.get(row.product_id) ?? "Product", quantity: Number(row.quantity) });
    heldBy.set(row.agent_location_id, list);
  }
  return locations
    .filter((row) => row.active !== false || alsoIds.includes(String(row.id)))
    .map((row) => {
      const agent = agents.get(String(row.agent_id));
      return {
        id: String(row.id), agentId: String(row.agent_id), agentName: String(agent?.name ?? "Agent"), state: String(row.state ?? ""), name: String(row.name ?? ""),
        branchId: String(row.branch_id), phone: agent?.whatsapp_phone || agent?.phone || null, held: heldBy.get(String(row.id)) ?? []
      };
    })
    .sort((a, b) => a.state.localeCompare(b.state) || a.agentName.localeCompare(b.agentName));
}

async function systemNow(orgId: string, hubId: string): Promise<CountLine[]> {
  const { data, error } = await supabase.from("agent_location_stock").select("product_id, quantity").eq("org_id", orgId).eq("agent_location_id", hubId);
  if (error) throw error;
  const names = new Map((await productNames(orgId)).map((row) => [row.id, row.name]));
  return ((data ?? []) as any[]).filter((row) => Number(row.quantity) > 0)
    .map((row) => ({ productId: String(row.product_id), productName: names.get(String(row.product_id)) ?? "Product", quantity: Number(row.quantity) }));
}

// ── Pastes ──────────────────────────────────────────────────────────────────

type CheckRow = {
  id: string; agent_location_id: string; check_date: string; pasted_at: string; raw_text: string; counted: CountLine[]; system: CountLine[];
  differences: Difference[]; matched: boolean; note: string | null; user_name: string;
};

async function pastesOn(orgId: string, dateKey: string, hubId?: string): Promise<CheckRow[]> {
  const out: CheckRow[] = [];
  for (let page = 0; page < 50; page += 1) {
    let query = supabase.from("stock_checks").select("id, agent_location_id, check_date, pasted_at, raw_text, counted, system, differences, matched, note, user_name")
      .eq("org_id", orgId).eq("check_date", dateKey).order("pasted_at").order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (hubId) query = query.eq("agent_location_id", hubId);
    const { data, error } = await query;
    if (error) throw error;
    out.push(...((data ?? []) as CheckRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

const byHub = (rows: CheckRow[]) => {
  const map = new Map<string, CheckRow[]>();
  for (const row of rows) { const list = map.get(row.agent_location_id) ?? []; list.push(row); map.set(row.agent_location_id, list); }
  return map;
};

function dayOf(dateKey: string, hub: Hub, pastes: CheckRow[], nowMs: number, s: StockCheckSettings, required: Set<string> | null = null): HubDay {
  const last = pastes[pastes.length - 1];
  const systemMatchesLast = !!last && differences(last.counted ?? [], hub.held).length === 0;
  // No list saved yet (before the deadline): every hub with stock is due.
  return hubDay(dateKey, pastes.map((row) => ({ atMs: Date.parse(row.pasted_at), matched: row.matched })), systemMatchesLast, nowMs, s, required ? required.has(hub.id) : true);
}

/** The hubs due that day (saved at the deadline), or null if not saved yet. */
async function requiredOn(orgId: string, dateKey: string): Promise<Set<string> | null> {
  const { data, error } = await supabase.from("stock_check_required").select("agent_location_id").eq("org_id", orgId).eq("check_date", dateKey).limit(5000);
  if (error) throw error;
  return (data ?? []).length ? new Set(((data ?? []) as any[]).map((row) => String(row.agent_location_id))) : null;
}

// ── The day's board ─────────────────────────────────────────────────────────

export async function stockCheckBoard(orgId: string, dateInput: string | null, nowMs = Date.now()) {
  const bonusSettings = await bonusSettingsFor(orgId);
  const s = checkSettings(bonusSettings);
  const today = lagosDay(nowMs);
  const dateKey = dateInput && /^\d{4}-\d{2}-\d{2}$/.test(dateInput) && dateInput <= today ? dateInput : today;
  const pastes = await pastesOn(orgId, dateKey);
  const grouped = byHub(pastes);
  const required = await requiredOn(orgId, dateKey);
  const hubs = await hubsWithStock(orgId, [...grouped.keys(), ...(required ?? [])]);
  const { data: chargeRows, error } = await supabase.from("stock_check_charges").select("id, agent_location_id, kind, amount, state").eq("org_id", orgId).eq("check_date", dateKey);
  if (error) throw error;
  const rows = hubs.map((hub) => {
    const list = grouped.get(hub.id) ?? [];
    const day = dayOf(dateKey, hub, list, nowMs, s, required);
    const last = list[list.length - 1];
    const charges = ((chargeRows ?? []) as any[]).filter((row) => row.agent_location_id === hub.id && row.state === "charged");
    return {
      hubId: hub.id, agentName: hub.agentName, state: hub.state, place: hub.name, phone: hub.phone,
      productCount: hub.held.length, status: day.status, deadlineMs: day.deadlineMs, fixByMs: day.fixByMs, late: day.late,
      pastes: list.length, lastPastedAt: last?.pasted_at ?? null, wrongLines: last ? (last.differences ?? []).length : 0,
      products: hub.held.map((row) => row.productName),
      charged: charges.reduce((sum, row) => sum + Number(row.amount), 0)
    };
  });
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  return {
    nowMs, today, date: dateKey, settings: { hour: s.hour, fixMinutes: s.fixMinutes, amount: s.amount, from: s.from },
    workingDay: isWorkingDay(dateKey, s),
    // Before the start day: everything works, nothing is charged.
    practice: dateKey < s.from,
    isToday: dateKey === today,
    hubs: rows,
    summary: {
      total: rows.filter((row) => row.status !== "not_due" && row.status !== "rest").length, matched: count("matched"), fixing: count("fixing"), notFixed: count("not_fixed"), missed: count("missed"), todo: count("todo"),
      chargedToday: ((chargeRows ?? []) as any[]).filter((row) => row.state === "charged").reduce((sum, row) => sum + Number(row.amount), 0)
    }
  };
}

// ── Items still off, per agent hub (Bright, 8 Dec 2026) ────────────────────
// For the red notice on the agent in Stock by Agent (Owner, Admin, Manager):
// each hub's LATEST paste, however old, against its stock NOW. No time limit:
// Bright, "don't clear it until the stock is corrected". It goes only when the
// system stock equals what was counted (or a later count agrees with it).

export async function openStockIssues(orgId: string) {
  // Every hub ever checked too: a hub whose system stock fell to 0 while the
  // agent still holds pieces is exactly the error this notice is for.
  const checked = new Set<string>();
  for (let page = 0; page < 50; page += 1) {
    const { data, error } = await supabase.from("stock_checks").select("agent_location_id").eq("org_id", orgId).order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    for (const row of (data ?? []) as any[]) checked.add(String(row.agent_location_id));
    if ((data ?? []).length < PAGE) break;
  }
  const hubs = await hubsWithStock(orgId, [...checked]);
  const latest = new Map<string, CheckRow>();
  for (let i = 0; i < hubs.length; i += 20) {
    await Promise.all(hubs.slice(i, i + 20).map(async (hub) => {
      const { data, error } = await supabase.from("stock_checks").select("id, agent_location_id, check_date, pasted_at, raw_text, counted, system, differences, matched, note, user_name")
        .eq("org_id", orgId).eq("agent_location_id", hub.id).order("pasted_at", { ascending: false }).limit(1);
      if (error) throw error;
      const row = (data ?? [])[0] as CheckRow | undefined;
      if (row) latest.set(hub.id, row);
    }));
  }
  const issues = hubs.flatMap((hub) => {
    const paste = latest.get(hub.id);
    if (!paste) return [];
    const items = differences(paste.counted ?? [], hub.held);
    return items.length ? [{ locationId: hub.id, agentId: hub.agentId, agentName: hub.agentName, checkedAt: paste.pasted_at, checkedBy: paste.user_name, items }] : [];
  });
  return { issues };
}

// ── Counts changed to the system's numbers (Bright, 8 Dec 2026) ────────────
// Owner / Admin / Manager only. Every hub-day where a re-paste copied the
// system's numbers instead of a real recount or a stock correction. They fine
// it (₦500, into the weekly bonus) or mark it not fake. The person pasting is
// not told until a fine is written.

export const COPIED_FINE = 500;

async function allPastes(orgId: string): Promise<CheckRow[]> {
  const out: CheckRow[] = [];
  for (let page = 0; page < 100; page += 1) {
    const { data, error } = await supabase.from("stock_checks").select("id, agent_location_id, check_date, pasted_at, raw_text, counted, system, differences, matched, note, user_name")
      .eq("org_id", orgId).order("pasted_at").order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    out.push(...((data ?? []) as CheckRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

const copiedOf = (list: CheckRow[]) => copiedCounts(list.map((row) => ({ pastedAt: row.pasted_at, matched: row.matched, counted: row.counted, system: row.system, note: row.note, byName: row.user_name })));

export async function copiedFlags(orgId: string) {
  const s = checkSettings(await bonusSettingsFor(orgId));
  const pastes = await allPastes(orgId);
  const groups = new Map<string, CheckRow[]>();
  for (const row of pastes) { const key = `${row.agent_location_id}|${row.check_date}`; const list = groups.get(key) ?? []; list.push(row); groups.set(key, list); }
  const found: Array<{ hubId: string; date: string; copied: NonNullable<ReturnType<typeof copiedOf>>; list: CheckRow[] }> = [];
  for (const [key, list] of groups) {
    const copied = copiedOf(list);
    if (copied) { const [hubId, date] = key.split("|"); found.push({ hubId, date, copied, list }); }
  }
  if (!found.length) return { flags: [], fine: COPIED_FINE, from: s.from };
  const hubs = new Map((await hubsWithStock(orgId, [...new Set(found.map((f) => f.hubId))])).map((hub) => [hub.id, hub]));
  const { data: decided, error } = await supabase.from("stock_check_charges").select("id, agent_location_id, check_date, amount, state, decided_by_name, decision_note, decided_at")
    .eq("org_id", orgId).eq("kind", "copied_count").limit(5000);
  if (error) throw error;
  const decision = new Map(((decided ?? []) as any[]).map((row) => [`${row.agent_location_id}|${row.check_date}`, row]));
  const flags = found.map(({ hubId, date, copied, list }) => {
    const hub = hubs.get(hubId);
    const d = decision.get(`${hubId}|${date}`);
    return {
      hubId, date, agentName: hub?.agentName ?? "Agent", state: hub?.state ?? "", ...copied,
      // Before the start day nothing is charged, so these are shown but cannot be fined.
      practice: date < s.from,
      // Every paste that day, exactly as she sent it (the pop-up, Bright 8 Dec 2026).
      pastes: list.map((row) => ({ pastedAt: row.pasted_at, matched: row.matched, raw: row.raw_text, note: row.note, byName: row.user_name, counted: row.counted, system: row.system })),
      decision: d ? { id: String(d.id), fined: d.state === "charged", amount: Number(d.amount), byName: d.decided_by_name ?? "", note: d.decision_note ?? "", at: d.decided_at ?? null } : null
    };
  }).sort((a, b) => b.laterAt.localeCompare(a.laterAt));
  return { flags, fine: COPIED_FINE, from: s.from };
}

export async function decideCopied(orgId: string, user: { name: string | null }, input: { hubId: string; date: string; fine: boolean; note: string }) {
  const bonusSettings = await bonusSettingsFor(orgId);
  const s = checkSettings(bonusSettings);
  if (input.fine && input.date < s.from) throw new BonusError(400, "That day was before the stock check started counting, so it cannot be fined.");
  const pause = input.fine ? await finePauseOn(orgId, "stock_check", input.date) : null;
  if (pause) throw new BonusError(400, finePauseMessage(pause));
  const list = (await pastesOn(orgId, input.date, input.hubId));
  if (!copiedOf(list)) throw new BonusError(404, "There is nothing to decide for that agent on that day any more.");
  const [hub] = (await hubsWithStock(orgId, [input.hubId])).filter((row) => row.id === input.hubId);
  if (!hub) throw new BonusError(404, "That agent hub was not found.");
  const person = await bonusPersonFor(orgId, bonusSettings);
  if (input.fine && !person) throw new BonusError(400, "No one is set as the Logistics bonus person, so there is nobody to fine. Set them in Logistics Bonus › Settings.");
  const row = {
    org_id: orgId, branch_id: hub.branchId, agent_location_id: hub.id, hub_label: `${hub.agentName} · ${hub.state}`, check_date: input.date,
    week_start: weekStartOf(input.date), kind: "copied_count", amount: input.fine ? COPIED_FINE : 0,
    user_id: person?.id ?? null, user_name: person?.name ?? "", state: input.fine ? "charged" : "not_charged",
    decided_by_name: user.name ?? "", decision_note: input.note.trim() || null, decided_at: new Date().toISOString()
  };
  const { error } = await supabase.from("stock_check_charges").upsert(row, { onConflict: "agent_location_id,check_date,kind" });
  if (error) throw error;
  return { ok: true };
}

// ── One hub: read a paste, save it ──────────────────────────────────────────

async function hubOrFail(orgId: string, hubId: string): Promise<Hub> {
  const [hub] = (await hubsWithStock(orgId, [hubId])).filter((row) => row.id === hubId);
  if (!hub) throw new BonusError(404, "That agent hub was not found.");
  return hub;
}

async function catalogFor(orgId: string, branchId: string) {
  return (await productNames(orgId)).filter((row) => row.active !== false && (!row.branch_id || row.branch_id === branchId))
    .map((row) => ({ id: row.id, name: row.name, sku: row.sku }));
}

async function aliasMap(orgId: string) {
  const { data, error } = await supabase.from("stock_paste_aliases").select("phrase, product_id").eq("org_id", orgId).limit(5000);
  if (error) throw error;
  return new Map(((data ?? []) as any[]).map((row) => [String(row.phrase), String(row.product_id)]));
}

/** What the app read from her paste. No system numbers here. */
export async function readHubPaste(orgId: string, hubId: string, text: string) {
  const hub = await hubOrFail(orgId, hubId);
  const catalog = await catalogFor(orgId, hub.branchId);
  const lines: ReadLine[] = readPaste(text.slice(0, 20_000), { catalog, heldIds: new Set(hub.held.map((row) => row.productId)), aliases: await aliasMap(orgId) });
  const named = new Set(lines.map((line) => line.productId).filter(Boolean));
  return {
    lines,
    // Products this agent holds that her paste doesn't mention: she must give a number (0 is fine).
    notMentioned: hub.held.filter((row) => !named.has(row.productId)).map((row) => ({ productId: row.productId, productName: row.productName })),
    catalog: catalog.map((row) => ({ productId: row.id, name: row.name }))
  };
}

export type SubmitLine = { productId: string; quantity: number; raw?: string; phrase?: string; picked?: boolean };

export async function submitHubCount(orgId: string, user: { id: string; name: string | null }, input: { hubId: string; text: string; lines: SubmitLine[]; note?: string }, nowMs = Date.now()) {
  const hub = await hubOrFail(orgId, input.hubId);
  const catalog = await catalogFor(orgId, hub.branchId);
  const names = new Map(catalog.map((row) => [row.id, row.name]));
  for (const line of input.lines) {
    if (!names.has(line.productId)) throw new BonusError(400, "One of the products isn't in the product list. Read the paste again.");
    if (!Number.isInteger(line.quantity) || line.quantity < 0 || line.quantity > 1_000_000) throw new BonusError(400, "Every count must be a whole number, 0 or more.");
  }
  const today = lagosDay(nowMs);
  const earlier = await pastesOn(orgId, today, hub.id);
  const sawSystem = earlier.some((row) => !row.matched);
  const note = String(input.note ?? "").trim();
  // After a paste that didn't match, she has seen the system's numbers: say what was checked.
  if (sawSystem && note.length < 5) throw new BonusError(400, "Write what you checked before pasting again (for example: \"Called the agent, he recounted\").");

  const counted: CountLine[] = [];
  for (const line of input.lines) {
    const existing = counted.find((row) => row.productId === line.productId);
    if (existing) existing.quantity += line.quantity;
    else counted.push({ productId: line.productId, productName: names.get(line.productId) ?? "", quantity: line.quantity });
  }
  // Anything the agent holds that is still not counted is a forgotten line.
  const missing = hub.held.filter((row) => !counted.some((line) => line.productId === row.productId));
  if (missing.length) throw new BonusError(400, `Give a count for: ${missing.map((row) => row.productName).join(", ")} (type 0 if none).`);

  const system = await systemNow(orgId, hub.id);
  const diffs = differences(counted, system);
  const matched = diffs.length === 0;
  const { data, error } = await supabase.from("stock_checks").insert({
    org_id: orgId, branch_id: hub.branchId, agent_location_id: hub.id, agent_id: hub.agentId, check_date: today, pasted_at: new Date(nowMs).toISOString(),
    raw_text: input.text.slice(0, 20_000), counted, system, differences: diffs, matched, note: note || null, user_id: user.id, user_name: user.name ?? ""
  }).select("id").single();
  if (error) throw error;

  // Remember the words she matched by hand.
  const learned = input.lines.filter((line) => line.picked && line.phrase && phraseKey(line.phrase)).map((line) => ({
    org_id: orgId, phrase: phraseKey(line.phrase!), product_id: line.productId, updated_by_name: user.name ?? null, updated_at: new Date(nowMs).toISOString()
  }));
  if (learned.length) {
    const { error: aliasError } = await supabase.from("stock_paste_aliases").upsert(learned, { onConflict: "org_id,phrase" });
    if (aliasError) logger.warn("stock check: could not remember words", { orgId, error: aliasError.message });
  }

  const s = checkSettings(await bonusSettingsFor(orgId));
  const all = [...earlier, { pasted_at: new Date(nowMs).toISOString(), matched, counted } as CheckRow];
  const day = dayOf(today, { ...hub, held: system }, all, nowMs, s);
  return { id: String((data as any).id), matched, differences: diffs, status: day.status, fixByMs: day.fixByMs, late: day.late };
}

/** Today's pastes for one hub, newest last. Differences show the system's numbers only after she pasted. */
export async function hubHistory(orgId: string, hubId: string, dateInput: string | null, nowMs = Date.now()) {
  const dateKey = dateInput && /^\d{4}-\d{2}-\d{2}$/.test(dateInput) ? dateInput : lagosDay(nowMs);
  const hub = await hubOrFail(orgId, hubId);
  const pastes = await pastesOn(orgId, dateKey, hubId);
  const s = checkSettings(await bonusSettingsFor(orgId));
  const day = dayOf(dateKey, hub, pastes, nowMs, s);
  return {
    hub: { hubId: hub.id, agentName: hub.agentName, state: hub.state, place: hub.name, phone: hub.phone, productCount: hub.held.length },
    status: day.status, deadlineMs: day.deadlineMs, fixByMs: day.fixByMs, late: day.late, nowMs,
    pastes: pastes.map((row) => ({ id: row.id, pastedAt: row.pasted_at, matched: row.matched, counted: row.counted, differences: row.differences, note: row.note, byName: row.user_name, raw: row.raw_text }))
  };
}

// ── A range of days: one line per agent ─────────────────────────────────────

/**
 * Every agent's record over a range (Bright, 2 Dec 2026: "This Week, This
 * Month, This Year"): days they had a paste, days the last paste matched,
 * pasted late, and the charges. Days before the start are practice: pastes
 * count, charges don't exist. Read from what was saved (pastes, charges), so
 * a past day never changes because stock moved since.
 */
export async function stockCheckRange(orgId: string, fromInput: string, toInput: string, nowMs = Date.now()) {
  const today = lagosDay(nowMs);
  const s = checkSettings(await bonusSettingsFor(orgId));
  const to = toInput > today ? today : toInput;
  const from = fromInput > to ? to : fromInput;
  const pastes: CheckRow[] = [];
  for (let page = 0; page < 200; page += 1) {
    const { data, error } = await supabase.from("stock_checks").select("id, agent_location_id, check_date, pasted_at, matched")
      .eq("org_id", orgId).gte("check_date", from).lte("check_date", to).order("pasted_at").order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    pastes.push(...((data ?? []) as CheckRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  const charges: any[] = [];
  for (let page = 0; page < 200; page += 1) {
    const { data, error } = await supabase.from("stock_check_charges").select("agent_location_id, check_date, kind, amount, state")
      .eq("org_id", orgId).gte("check_date", from).lte("check_date", to).order("id").range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    charges.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }
  const hubs = await hubsWithStock(orgId, [...new Set([...pastes.map((row) => row.agent_location_id), ...charges.map((row) => String(row.agent_location_id))])]);
  let workingDays = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) if (isWorkingDay(day, s)) workingDays += 1;

  const rows = hubs.map((hub) => {
    const mine = pastes.filter((row) => row.agent_location_id === hub.id);
    const byDay = new Map<string, CheckRow[]>();
    for (const row of mine) { const list = byDay.get(row.check_date) ?? []; list.push(row); byDay.set(row.check_date, list); }
    const myCharges = charges.filter((row) => String(row.agent_location_id) === hub.id);
    const deadline = (day: string) => Date.parse(`${day}T${String(s.hour).padStart(2, "0")}:00:00+01:00`);
    const days = [...new Set([...byDay.keys(), ...myCharges.map((row) => String(row.check_date))])].sort().reverse().map((day) => {
      const list = byDay.get(day) ?? [];
      const cs = myCharges.filter((row) => String(row.check_date) === day && row.state === "charged");
      return {
        date: day, pastes: list.length, matched: list.length > 0 && list[list.length - 1].matched,
        late: list.length > 0 && Date.parse(list[0].pasted_at) > deadline(day),
        missed: cs.some((row) => row.kind === "missed"), notFixed: cs.some((row) => row.kind === "mismatch"),
        charged: cs.reduce((sum, row) => sum + Number(row.amount), 0)
      };
    });
    return {
      hubId: hub.id, agentName: hub.agentName, state: hub.state, place: hub.name, productCount: hub.held.length,
      daysPasted: days.filter((day) => day.pastes > 0).length,
      daysMatched: days.filter((day) => day.matched).length,
      daysLate: days.filter((day) => day.late).length,
      missed: days.filter((day) => day.missed).length,
      notFixed: days.filter((day) => day.notFixed).length,
      charged: days.reduce((sum, day) => sum + day.charged, 0),
      days
    };
  });
  const total = (key: "daysPasted" | "daysMatched" | "missed" | "notFixed" | "charged" | "daysLate") => rows.reduce((sum, row) => sum + row[key], 0);
  return {
    nowMs, today, from, to, workingDays, practiceUntil: s.from,
    settings: { hour: s.hour, fixMinutes: s.fixMinutes, amount: s.amount, from: s.from },
    hubs: rows,
    summary: { agents: rows.length, pastes: total("daysPasted"), matched: total("daysMatched"), late: total("daysLate"), missed: total("missed"), notFixed: total("notFixed"), charged: total("charged") }
  };
}

// ── The job: charges ────────────────────────────────────────────────────────

async function chargeDayFor(orgId: string, dateKey: string, nowMs: number) {
  const bonusSettings = await bonusSettingsFor(orgId);
  const s = checkSettings(bonusSettings);
  if (dateKey < s.from) return 0;
  const pastes = byHub(await pastesOn(orgId, dateKey));
  let required = await requiredOn(orgId, dateKey);
  const deadlinePassed = nowMs >= Date.parse(`${dateKey}T${String(s.hour).padStart(2, "0")}:00:00+01:00`);
  if (!required && deadlinePassed) {
    // Only for today: a later day's stock can't say who was due yesterday.
    if (dateKey !== lagosDay(nowMs)) return 0;
    const due = (await hubsWithStock(orgId)).filter((hub) => hub.held.length > 0);
    if (due.length) {
      const { error } = await supabase.from("stock_check_required").upsert(
        due.map((hub) => ({ org_id: orgId, check_date: dateKey, agent_location_id: hub.id })), { onConflict: "org_id,check_date,agent_location_id", ignoreDuplicates: true });
      if (error) throw error;
    }
    required = new Set(due.map((hub) => hub.id));
  }
  if (!required) return 0;
  const hubs = await hubsWithStock(orgId, [...pastes.keys(), ...required]);
  const person = await bonusPersonFor(orgId, bonusSettings);
  const rows: any[] = [];
  for (const hub of hubs) {
    const day = dayOf(dateKey, hub, pastes.get(hub.id) ?? [], nowMs, s, required);
    const base = {
      org_id: orgId, branch_id: hub.branchId, agent_location_id: hub.id, hub_label: `${hub.agentName} · ${hub.state}`, check_date: dateKey,
      week_start: weekStartOf(dateKey), amount: s.amount, user_id: person?.id ?? null, user_name: person?.name ?? "", state: person ? "charged" : "not_charged"
    };
    if (day.owesMissed) rows.push({ ...base, kind: "missed" });
    if (day.owesMismatch) rows.push({ ...base, kind: "mismatch" });
  }
  if (!rows.length || await finesPausedOn(orgId, "stock_check", dateKey)) return 0;
  // Insert-only: a charge already written (or cancelled) is left alone.
  const { data, error } = await supabase.from("stock_check_charges").upsert(rows, { onConflict: "agent_location_id,check_date,kind", ignoreDuplicates: true }).select("id");
  if (error) throw error;
  return (data ?? []).length;
}

export async function runStockCheckJob(nowMs = Date.now()) {
  const { data: orgs, error } = await supabase.from("organizations").select("id");
  if (error) throw error;
  const today = lagosDay(nowMs);
  for (const org of (orgs ?? []) as Array<{ id: string }>) {
    try {
      // Yesterday too, in case the server was down when a window closed.
      for (const day of [addDays(today, -1), today]) {
        const written = await chargeDayFor(org.id, day, nowMs);
        if (written) logger.info("stock check: charges written", { orgId: org.id, day, written });
      }
    } catch (jobError: any) {
      logger.error("stock check job failed", { orgId: org.id, error: String(jobError?.message ?? jobError) });
    }
  }
}
