// Call recordings (Bright, 6 Dec 2026) - step 1 of "Cube ACR in Protohub".
//
// The Android app records a rep's phone call and asks here whether to upload
// it. Only calls to a number that belongs to an order or cart are uploaded and
// linked to it; any other call (family, friends) never leaves the phone.
// Leaders (Owner, Admin, Manager, Head of Sales) hear every call; a rep hears
// only their own; nobody else hears any. Recordings are deleted after 60 days.
// Only leaders can pause recording for a rep - reps cannot turn it off.
import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { supabase } from "../lib/supabase.js";
import { requireAuth, scopeOf } from "../middleware/auth.js";
import { humanFieldErrors } from "../lib/validation-message.js";
import { nigerianPhoneCore, nigerianPhoneForSave } from "../lib/ng-phone.js";
import { phoneVariants } from "../lib/call-phone-variants.js";
import { phoneHealth } from "../lib/call-recorder-health-model.js";
import { coverageForDay } from "../lib/call-coverage.js";
import { sendPushToUsers } from "../lib/push.js";
import { logger } from "../lib/logger.js";

const router = Router();
router.use(requireAuth);

const BUCKET = "call-recordings";
const LEADER_ROLES = ["Owner", "Admin", "Manager"];
/** People who make customer calls and may hear their own. */
const CALLER_ROLES = ["Sales Rep", "Recovery Rep", "Sales Closer"];
const MAX_BYTES = 25 * 1024 * 1024;

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });
const sendError = (res: any, error: any, fallback: string) => {
  const status = Number(error?.status) || 500;
  res.status(status).json({ error: status === 500 ? (error?.message ?? fallback) : error.message });
};

/** Owner/Admin/Manager, or a rep made Head of Sales. Follows view-as. */
export async function isCallLeader(req: Request): Promise<boolean> {
  const { role, id } = scopeOf(req);
  if (LEADER_ROLES.includes(role)) return true;
  const { data } = await supabase.from("users").select("is_head_of_sales_rep").eq("id", id).maybeSingle();
  return Boolean(data?.is_head_of_sales_rep);
}

type Match = { kind: "order" | "cart"; id: string; branchId: string; mine: boolean; at: string };

/** The digits that identify a number however it was typed (last 10 in Nigeria, else last 9). */
export function phoneCore(raw: string): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  const ng = nigerianPhoneCore(raw);
  if (/^[789]\d{9}$/.test(ng)) return ng;
  return digits.length >= 9 ? digits.slice(-9) : "";
}

/**
 * The order or cart this number belongs to: the rep's own first, newest first.
 * Matches the order/cart phone, its WhatsApp number (Bright, 7 Dec 2026: many
 * customers call from one number and WhatsApp from another), and any number a
 * rep added to that customer by hand (call_extra_numbers).
 */
export async function findCustomer(orgId: string, repId: string, phone: string): Promise<Match | null> {
  const variants = phoneVariants(phone);
  if (variants.length === 0) return null;
  const list = variants.join(",");
  const either = `phone.in.(${list}),whatsapp.in.(${list})`;
  const core = phoneCore(phone);
  const [orders, carts, extra] = await Promise.all([
    supabase.from("orders").select("id, branch_id, assigned_rep_id, created_at")
      .eq("org_id", orgId).or(either).order("created_at", { ascending: false }).limit(20),
    supabase.from("abandoned_carts").select("id, branch_id, assigned_rep_id, created_at")
      .eq("org_id", orgId).or(either).order("created_at", { ascending: false }).limit(20),
    core ? supabase.from("call_extra_numbers").select("order_id, cart_id").eq("org_id", orgId).eq("phone_core", core).limit(20)
      : Promise.resolve({ data: [] as any[], error: null })
  ]);
  if (orders.error) throw orders.error;
  if (carts.error) throw carts.error;
  if (extra.error) throw extra.error;
  const orderRows = [...(orders.data ?? [])];
  const cartRows = [...(carts.data ?? [])];
  const extraOrders = (extra.data ?? []).map((x: any) => x.order_id).filter((id: any) => id && !orderRows.some((r: any) => String(r.id) === String(id)));
  const extraCarts = (extra.data ?? []).map((x: any) => x.cart_id).filter((id: any) => id && !cartRows.some((r: any) => String(r.id) === String(id)));
  if (extraOrders.length) {
    const more = await supabase.from("orders").select("id, branch_id, assigned_rep_id, created_at").eq("org_id", orgId).in("id", extraOrders);
    if (more.error) throw more.error;
    orderRows.push(...(more.data ?? []));
  }
  if (extraCarts.length) {
    const more = await supabase.from("abandoned_carts").select("id, branch_id, assigned_rep_id, created_at").eq("org_id", orgId).in("id", extraCarts);
    if (more.error) throw more.error;
    cartRows.push(...(more.data ?? []));
  }
  const rows: Match[] = [
    ...orderRows.filter((r: any) => r.branch_id).map((r: any) => ({ kind: "order" as const, id: String(r.id), branchId: r.branch_id, mine: r.assigned_rep_id === repId, at: r.created_at ?? "" })),
    ...cartRows.filter((r: any) => r.branch_id).map((r: any) => ({ kind: "cart" as const, id: String(r.id), branchId: r.branch_id, mine: r.assigned_rep_id === repId, at: r.created_at ?? "" }))
  ];
  if (rows.length === 0) return null;
  const rank = (m: Match) => (m.mine ? 0 : 2) + (m.kind === "order" ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || b.at.localeCompare(a.at));
  return rows[0];
}

async function pausedFor(orgId: string, userId: string): Promise<boolean> {
  const { data } = await supabase.from("call_recording_pauses").select("paused").eq("org_id", orgId).eq("user_id", userId).maybeSingle();
  return Boolean(data?.paused);
}

const REP_PAGE_LINK = "/dashboard/admin/call-recording";

/** Bell + push to one person. Never throws: the save it follows has already worked. */
async function tellUser(orgId: string, userId: string, title: string, message: string) {
  try {
    const ins = await supabase.from("system_notifications").insert({ org_id: orgId, recipient_id: userId, type: "info", title, message, link: REP_PAGE_LINK, read: false });
    if (ins.error) logger.warn("call recordings: bell insert failed", { error: ins.error.message });
    await sendPushToUsers(orgId, [userId], { title, body: message, url: REP_PAGE_LINK, kind: "call_feedback" });
  } catch (err) {
    logger.warn("call recordings: tell user failed", { userId, error: (err as Error).message });
  }
}

const mapRow = (r: any) => ({
  id: r.id,
  repId: r.rep_id,
  repName: r.rep_name,
  phone: r.phone,
  direction: r.direction,
  startedAt: r.started_at,
  seconds: r.duration_seconds,
  bytes: r.bytes,
  method: r.method,
  orderId: r.order_id,
  cartId: r.cart_id,
  matchedBy: r.matched_by,
  deleteAfter: r.delete_after
});

// ── The phone: is recording paused for me? ──────────────────────────────────
router.get("/me", async (req, res) => {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.id;
    const [paused, leader, me, phone] = await Promise.all([
      pausedFor(orgId, userId),
      isCallLeader(req),
      supabase.from("users").select("role, extra_pages, active").eq("org_id", orgId).eq("id", userId).maybeSingle(),
      supabase.from("call_recorder_phones").select("*").eq("org_id", orgId).eq("user_id", userId).maybeSingle()
    ]);
    if (me.error) throw me.error;
    if (phone.error) throw phone.error;
    // Must record: a caller the Owner turned Call Recording on for, not paused.
    // Their Android app stays locked until every setup step is done.
    const mustRecord = !paused && !req.user!.readOnly && me.data?.active !== false
      && CALLER_ROLES.includes(me.data?.role ?? "")
      && Array.isArray(me.data?.extra_pages) && me.data!.extra_pages.includes("Call Recording");
    const p: any = phone.data;
    const health = p ? phoneHealth({
      recorderOn: p.recorder_on, switchedOn: p.switched_on, micOk: p.mic_ok, phoneOk: p.phone_ok, callLogOk: p.call_log_ok,
      batteryOk: p.battery_ok, autostartDone: p.autostart_done, failed: p.failed, checkedAt: p.checked_at
    }, paused, Date.now()) : null;
    res.json({ paused, leader, mustRecord, phone: health ? { ...health, checkedAt: p.checked_at, device: p.device } : null });
  } catch (error) { sendError(res, error, "Could not check recording."); }
});

// ── The phone: may I upload this call? ──────────────────────────────────────
// Sound types Protohub stores and plays (phone uploads and recordings added by hand).
const EXTENSIONS: Record<string, string> = {
  "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/mpeg": "mp3", "audio/mp3": "mp3",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/x-caf": "caf", "audio/webm": "webm", "audio/ogg": "ogg", "audio/3gpp": "3gp", "audio/amr": "amr"
};
const uploadSchema = z.object({
  /** Put on this customer by hand (a number on neither the phone nor WhatsApp field). */
  orderId: z.string().min(1).max(80).optional(),
  cartId: z.string().min(1).max(80).optional(),
  clientKey: z.string().min(1).max(200),
  phone: z.string().min(3).max(40),
  direction: z.enum(["in", "out"]).nullable().optional(),
  startedAt: z.string().min(10).max(40),
  seconds: z.number().int().min(0).max(24 * 3600),
  bytes: z.number().int().min(1).max(MAX_BYTES),
  method: z.string().max(40).optional(),
  /** App 1.6: the phone's own recording can be MP3 etc.; older apps send none (m4a). */
  mimeType: z.string().max(60).optional(),
  device: z.string().max(120).optional()
});

/** The order or cart a rep picked by hand: a rep may only pick their own; leaders any. */
async function chosenCustomer(req: Request, orderId?: string, cartId?: string): Promise<Match> {
  const table = orderId ? "orders" : "abandoned_carts";
  const { data, error } = await supabase.from(table).select("id, branch_id, assigned_rep_id, created_at")
    .eq("org_id", req.user!.orgId).eq("id", orderId ?? cartId!).maybeSingle();
  if (error) throw error;
  if (!data) throw httpError(404, orderId ? "That order was not found." : "That cart was not found.");
  if (!data.branch_id) throw httpError(400, "That record has no branch yet, so a call cannot be added to it.");
  const mine = data.assigned_rep_id === req.user!.id;
  if (!mine && !(await isCallLeader(req))) throw httpError(403, "You can only add a call to your own orders and carts.");
  return { kind: orderId ? "order" : "cart", id: String(data.id), branchId: data.branch_id, mine, at: data.created_at ?? "" };
}

// ── The phone: find the customer for a call that matched nobody ─────────────
router.get("/customer-search", async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 60);
  try {
    const leader = await isCallLeader(req);
    const orgId = req.user!.orgId;
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const digits = q.replace(/\D/g, "");
    // Safe for PostgREST .or(): letters, digits and spaces only.
    const words = q.replace(/[^\p{L}\p{N} ]/gu, " ").trim();
    const build = (table: "orders" | "abandoned_carts") => {
      let query = supabase.from(table).select("id, customer, phone, whatsapp, product_name, status, created_at, assigned_rep_id")
        .eq("org_id", orgId).gte("created_at", since).order("created_at", { ascending: false }).limit(15);
      if (!leader) query = query.eq("assigned_rep_id", req.user!.id);
      if (digits.length >= 4) {
        const tail = digits.replace(/^(234|0)/, "").slice(-10);
        query = query.or(`phone.ilike.%${tail}%,whatsapp.ilike.%${tail}%`);
      } else if (words) {
        query = query.ilike("customer", `%${words}%`);
      }
      return query;
    };
    const [orders, carts] = await Promise.all([build("orders"), build("abandoned_carts")]);
    if (orders.error) throw orders.error;
    if (carts.error) throw carts.error;
    const pick = (kind: "order" | "cart") => (r: any) => ({
      kind, id: String(r.id), customer: r.customer ?? "", phone: r.phone ?? "", whatsapp: r.whatsapp ?? "",
      product: r.product_name ?? "", status: String(r.status ?? ""), createdAt: r.created_at
    });
    const results = [...(orders.data ?? []).map(pick("order")), ...(carts.data ?? []).map(pick("cart"))]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 20);
    res.json({ results });
  } catch (error) { sendError(res, error, "Could not search your customers."); }
});

router.post("/uploads", async (req, res) => {
  const parsed = uploadSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const body = parsed.data;
  const orgId = req.user!.orgId;
  const repId = req.user!.id;
  try {
    const startedAt = new Date(body.startedAt);
    if (Number.isNaN(startedAt.getTime())) throw httpError(400, "The call time is not a real date.");

    const existing = await supabase.from("call_recordings").select("id, status, storage_path, order_id, cart_id")
      .eq("org_id", orgId).eq("rep_id", repId).eq("client_key", body.clientKey).maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data?.status === "ready") {
      res.json({ already: true, id: existing.data.id, orderId: existing.data.order_id, cartId: existing.data.cart_id });
      return;
    }

    let match: Match | null;
    let byHand = false;
    if (body.orderId || body.cartId) {
      match = await chosenCustomer(req, body.orderId, body.cartId);
      byHand = true;
      // Remember the number, so this customer's next call from it matches by itself.
      const core = phoneCore(body.phone);
      if (core) {
        const ins = await supabase.from("call_extra_numbers").insert({
          org_id: orgId, phone_core: core, order_id: body.orderId ?? null, cart_id: body.orderId ? null : body.cartId ?? null, added_by: repId
        });
        if (ins.error && ins.error.code !== "23505") throw ins.error;
      }
    } else {
      match = await findCustomer(orgId, repId, body.phone);
    }
    if (!match) { res.json({ skip: true, reason: "not_customer" }); return; }

    let row = existing.data;
    if (row && byHand) {
      // A half-sent upload from before: move it to the customer the rep picked.
      const moved = await supabase.from("call_recordings").update({
        order_id: match.kind === "order" ? match.id : null, cart_id: match.kind === "cart" ? match.id : null,
        branch_id: match.branchId, matched_by: "added"
      }).eq("id", row.id).select("id, status, storage_path, order_id, cart_id").single();
      if (moved.error) throw moved.error;
      row = moved.data;
    }
    if (!row) {
      const insert = await supabase.from("call_recordings").insert({
        org_id: orgId,
        branch_id: match.branchId,
        rep_id: repId,
        rep_name: req.user!.name ?? "",
        phone: nigerianPhoneForSave(body.phone),
        direction: body.direction ?? null,
        started_at: startedAt.toISOString(),
        duration_seconds: body.seconds,
        bytes: body.bytes,
        method: body.method ?? null,
        device: body.device ?? null,
        order_id: match.kind === "order" ? match.id : null,
        cart_id: match.kind === "cart" ? match.id : null,
        matched_by: byHand ? "added" : `${match.mine ? "rep_" : ""}${match.kind}`,
        storage_path: "pending",
        client_key: body.clientKey
      }).select("id, status, storage_path, order_id, cart_id").single();
      if (insert.error) throw insert.error;
      // The name's ending is only a label: the sound type sent with the file decides playback.
      const ext = (body.mimeType && EXTENSIONS[body.mimeType.toLowerCase().split(";")[0].trim()]) || "m4a";
      const path = `${orgId}/${insert.data.id}.${ext}`;
      const upd = await supabase.from("call_recordings").update({ storage_path: path }).eq("id", insert.data.id);
      if (upd.error) throw upd.error;
      row = { ...insert.data, storage_path: path };
    }

    const signed = await supabase.storage.from(BUCKET).createSignedUploadUrl(row.storage_path, { upsert: true });
    if (signed.error || !signed.data) throw httpError(500, `Could not get an upload link: ${signed.error?.message ?? "no link"}`);
    res.status(201).json({ id: row.id, uploadUrl: signed.data.signedUrl, orderId: row.order_id, cartId: row.cart_id });
  } catch (error) { sendError(res, error, "Could not start the upload."); }
});

// ── iPhone (or any phone): add a recording to an order or cart by hand ──────
// The iPhone's own record button saves the call in Notes; the rep shares the
// file here. The rep who adds it counts as the rep on the call.

const addedSchema = z.object({
  orderId: z.string().min(1).max(80).optional(),
  cartId: z.string().min(1).max(80).optional(),
  mimeType: z.string().max(60),
  bytes: z.number().int().min(1).max(MAX_BYTES),
  seconds: z.number().int().min(0).max(24 * 3600).optional(),
  startedAt: z.string().max(40).optional()
}).refine((b) => Boolean(b.orderId) !== Boolean(b.cartId), { message: "Pick one order or one cart." });

router.post("/added", async (req, res) => {
  const parsed = addedSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  const body = parsed.data;
  const orgId = req.user!.orgId;
  try {
    if (req.user!.readOnly) throw httpError(403, "This account can only look.");
    const leader = await isCallLeader(req);
    if (!leader && !CALLER_ROLES.includes(String(req.user!.role))) throw httpError(403, "Only sales reps and leaders can add call recordings.");
    const ext = EXTENSIONS[body.mimeType.toLowerCase()];
    if (!ext) throw httpError(400, "That file is not a sound recording Protohub can play. Share the recording from Notes as an audio file (.m4a).");
    const table = body.orderId ? "orders" : "abandoned_carts";
    const { data: target, error: targetError } = await supabase.from(table).select("id, phone, branch_id")
      .eq("org_id", orgId).eq("id", body.orderId ?? body.cartId!).maybeSingle();
    if (targetError) throw targetError;
    if (!target) throw httpError(404, body.orderId ? "Order not found." : "Cart not found.");
    if (!target.branch_id) throw httpError(400, "This record has no branch yet, so the recording cannot be added.");
    const startedAt = body.startedAt && !Number.isNaN(new Date(body.startedAt).getTime()) ? new Date(body.startedAt) : new Date();
    const id = randomUUID();
    const path = `${orgId}/${id}.${ext}`;
    const insert = await supabase.from("call_recordings").insert({
      id, org_id: orgId, branch_id: target.branch_id, rep_id: req.user!.id, rep_name: req.user!.name ?? "",
      phone: nigerianPhoneForSave(String(target.phone ?? "")) || "unknown", direction: null,
      started_at: startedAt.toISOString(), duration_seconds: body.seconds ?? 0, bytes: body.bytes,
      method: "IPHONE", device: "Added by hand",
      order_id: body.orderId ?? null, cart_id: body.cartId ?? null, matched_by: "added",
      storage_path: path, client_key: `added:${id}`
    });
    if (insert.error) throw insert.error;
    const signed = await supabase.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (signed.error || !signed.data) throw httpError(500, `Could not get an upload link: ${signed.error?.message ?? "no link"}`);
    res.status(201).json({ id, uploadUrl: signed.data.signedUrl });
  } catch (error) { sendError(res, error, "Could not add the recording."); }
});

// ── The phone: the file is up ───────────────────────────────────────────────
router.post("/:id/done", async (req, res) => {
  try {
    const { data: row, error } = await supabase.from("call_recordings").select("id, rep_id, storage_path, order_id, cart_id")
      .eq("org_id", req.user!.orgId).eq("id", req.params.id).maybeSingle();
    if (error) throw error;
    if (!row || row.rep_id !== req.user!.id) throw httpError(404, "Recording not found.");
    const slash = row.storage_path.lastIndexOf("/");
    const listed = await supabase.storage.from(BUCKET).list(row.storage_path.slice(0, slash), { search: row.storage_path.slice(slash + 1) });
    if (listed.error) throw listed.error;
    if (!(listed.data ?? []).some((f) => f.name === row.storage_path.slice(slash + 1))) {
      throw httpError(409, "The file did not arrive. The app will try again.");
    }
    const upd = await supabase.from("call_recordings").update({ status: "ready" }).eq("id", row.id);
    if (upd.error) throw upd.error;
    res.json({ ok: true, orderId: row.order_id, cartId: row.cart_id });
  } catch (error) { sendError(res, error, "Could not finish the upload."); }
});

// ── Order / cart details: every call with this customer ─────────────────────
type Linked = { kind: "order" | "cart"; id: string; at: string };

/**
 * Every order and cart of the same customer: the same phone or WhatsApp number
 * (either way round), plus numbers a rep put on any of them by hand. A customer
 * called over weeks has calls on several orders and carts; all of them belong
 * on each of their pages.
 */
export async function customerLinks(orgId: string, start: { orderId?: string; cartId?: string }): Promise<Linked[]> {
  const table = start.orderId ? "orders" : "abandoned_carts";
  const startId = start.orderId || start.cartId || "";
  const { data: own, error } = await supabase.from(table).select("id, phone, whatsapp, created_at").eq("org_id", orgId).eq("id", startId).maybeSingle();
  if (error) throw error;
  const found = new Map<string, Linked>();
  const add = (kind: "order" | "cart", r: any) => { if (r?.id != null) found.set(`${kind}:${r.id}`, { kind, id: String(r.id), at: r.created_at ?? "" }); };
  if (!own) return [{ kind: start.orderId ? "order" : "cart", id: startId, at: "" }];
  add(start.orderId ? "order" : "cart", own);
  const typed = [own.phone, own.whatsapp].filter((v: any) => typeof v === "string" && v.trim());
  const extra = await supabase.from("call_extra_numbers").select("phone_core").eq("org_id", orgId)
    .eq(start.orderId ? "order_id" : "cart_id", startId).limit(20);
  if (extra.error) throw extra.error;
  const cores = new Set<string>([...typed.map((v: string) => phoneCore(v)), ...(extra.data ?? []).map((x: any) => x.phone_core)].filter(Boolean));
  const variants = [...new Set(typed.flatMap((v: string) => phoneVariants(v)))];
  const [orders, carts, extras] = await Promise.all([
    variants.length ? supabase.from("orders").select("id, created_at").eq("org_id", orgId)
      .or(`phone.in.(${variants.join(",")}),whatsapp.in.(${variants.join(",")})`).order("created_at", { ascending: false }).limit(50)
      : Promise.resolve({ data: [] as any[], error: null }),
    variants.length ? supabase.from("abandoned_carts").select("id, created_at").eq("org_id", orgId)
      .or(`phone.in.(${variants.join(",")}),whatsapp.in.(${variants.join(",")})`).order("created_at", { ascending: false }).limit(50)
      : Promise.resolve({ data: [] as any[], error: null }),
    cores.size ? supabase.from("call_extra_numbers").select("order_id, cart_id").eq("org_id", orgId).in("phone_core", [...cores]).limit(100)
      : Promise.resolve({ data: [] as any[], error: null })
  ]);
  if (orders.error) throw orders.error;
  if (carts.error) throw carts.error;
  if (extras.error) throw extras.error;
  (orders.data ?? []).forEach((r: any) => add("order", r));
  (carts.data ?? []).forEach((r: any) => add("cart", r));
  for (const x of extras.data ?? []) {
    if (x.order_id && !found.has(`order:${x.order_id}`)) found.set(`order:${x.order_id}`, { kind: "order", id: String(x.order_id), at: "" });
    if (x.cart_id && !found.has(`cart:${x.cart_id}`)) found.set(`cart:${x.cart_id}`, { kind: "cart", id: String(x.cart_id), at: "" });
  }
  return [...found.values()];
}

router.get("/", async (req, res) => {
  const orderId = typeof req.query.orderId === "string" ? req.query.orderId : "";
  const cartId = typeof req.query.cartId === "string" ? req.query.cartId : "";
  try {
    const leader = await isCallLeader(req);
    const { role, id } = scopeOf(req);
    // Leaders hear every call; a rep hears their own; nobody else hears any.
    const repLike = !leader && CALLER_ROLES.includes(role);
    if (!leader && !repLike) { res.json({ recordings: [], canListen: false }); return; }
    let query = supabase.from("call_recordings").select("*").eq("org_id", req.user!.orgId).eq("status", "ready")
      .order("started_at", { ascending: false }).limit(200);
    let links: Linked[] = [];
    if (orderId || cartId) {
      links = await customerLinks(req.user!.orgId, orderId ? { orderId } : { cartId });
      const orderIds = links.filter((l) => l.kind === "order").map((l) => l.id);
      const cartIds = links.filter((l) => l.kind === "cart").map((l) => l.id);
      // Ids are text; quote them so PostgREST reads each as one value.
      const q = (ids: string[]) => ids.map((v) => `"${v.replace(/"/g, "")}"`).join(",");
      const parts = [orderIds.length ? `order_id.in.(${q(orderIds)})` : "", cartIds.length ? `cart_id.in.(${q(cartIds)})` : ""].filter(Boolean);
      query = query.or(parts.join(","));
    }
    if (!leader) query = query.eq("rep_id", id);
    const { data, error } = await query;
    if (error) throw error;
    const at = new Map(links.map((l) => [`${l.kind}:${l.id}`, l.at]));
    const recordings = (data ?? []).map((r: any) => {
      const here = orderId ? r.order_id === orderId : r.cart_id === cartId;
      const kind = r.order_id ? "order" : "cart";
      const linkId = r.order_id ?? r.cart_id;
      // Calls made on this customer's other orders or carts say where they came from.
      return { ...mapRow(r), elsewhere: here || !(orderId || cartId) ? null : { kind, id: String(linkId), createdAt: at.get(`${kind}:${linkId}`) || null } };
    });
    res.json({ recordings, canListen: true, leader });
  } catch (error) { sendError(res, error, "Could not load the calls."); }
});

// ── Play one: a 10-minute private link ──────────────────────────────────────
router.get("/:id/play", async (req, res) => {
  try {
    const { data: row, error } = await supabase.from("call_recordings").select("id, rep_id, storage_path, status")
      .eq("org_id", req.user!.orgId).eq("id", req.params.id).maybeSingle();
    if (error) throw error;
    if (!row || row.status !== "ready") throw httpError(404, "Recording not found.");
    if (!(await isCallLeader(req)) && row.rep_id !== scopeOf(req).id) throw httpError(403, "Only leaders and the rep on the call can hear it.");
    const signed = await supabase.storage.from(BUCKET).createSignedUrl(row.storage_path, 600);
    if (signed.error || !signed.data) throw httpError(500, `Could not open the recording: ${signed.error?.message ?? "no link"}`);
    res.json({ url: signed.data.signedUrl });
  } catch (error) { sendError(res, error, "Could not open the recording."); }
});

// ── Call Listening hub (leaders) ────────────────────────────────────────────
// Every recorded call in a date range, with who heard it and its score. A
// score is a Rep Coaching call review (sales_call_reviews.recording_id).
const hubSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
});

const kindOf = (r: any): "phone" | "whatsapp" | "iphone" =>
  r.matched_by === "added" ? "iphone" : String(r.method ?? "").startsWith("WHATSAPP") ? "whatsapp" : "phone";

router.get("/hub", async (req, res) => {
  const parsed = hubSchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Pick a date range." }); return; }
  const orgId = req.user!.orgId;
  try {
    if (!(await isCallLeader(req))) throw httpError(403, "Only the Owner and leaders can open Call Listening.");
    // Lagos days: the range runs from 00:00 on "from" to 23:59 on "to", West Africa Time.
    const fromIso = new Date(`${parsed.data.from}T00:00:00+01:00`).toISOString();
    const toIso = new Date(`${parsed.data.to}T23:59:59.999+01:00`).toISOString();
    const { data: rows, error } = await supabase.from("call_recordings").select("*")
      .eq("org_id", orgId).eq("status", "ready").gte("started_at", fromIso).lte("started_at", toIso)
      .order("started_at", { ascending: false }).limit(1000);
    if (error) throw error;
    const list = rows ?? [];
    const ids = list.map((r: any) => r.id);
    const orderIds = [...new Set(list.map((r: any) => r.order_id).filter(Boolean))];
    const cartIds = [...new Set(list.map((r: any) => r.cart_id).filter(Boolean))];
    const chunks = <T,>(arr: T[], n = 200) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
    const listens: any[] = [], reviews: any[] = [], orders: any[] = [], carts: any[] = [];
    const markCounts = new Map<string, number>();
    for (const part of chunks(ids)) {
      const [l, rv, mk] = await Promise.all([
        supabase.from("call_recording_listens").select("recording_id, user_id, user_name, last_at").in("recording_id", part),
        supabase.from("sales_call_reviews").select("id, recording_id, star_score, outcome, reviewer_notes, reviewer_id, created_at").in("recording_id", part),
        supabase.from("call_recording_marks").select("recording_id").in("recording_id", part)
      ]);
      if (l.error) throw l.error;
      if (rv.error) throw rv.error;
      if (mk.error) throw mk.error;
      listens.push(...(l.data ?? []));
      reviews.push(...(rv.data ?? []));
      for (const m of mk.data ?? []) markCounts.set(m.recording_id, (markCounts.get(m.recording_id) ?? 0) + 1);
    }
    for (const part of chunks(orderIds)) {
      const o = await supabase.from("orders").select("id, customer, product_name, status, amount").eq("org_id", orgId).in("id", part);
      if (o.error) throw o.error;
      orders.push(...(o.data ?? []));
    }
    for (const part of chunks(cartIds)) {
      const c = await supabase.from("abandoned_carts").select("id, customer, product_name, status, amount").eq("org_id", orgId).in("id", part);
      if (c.error) throw c.error;
      carts.push(...(c.data ?? []));
    }
    const reviewerIds = [...new Set(reviews.map((r) => r.reviewer_id).filter(Boolean))];
    const reviewerNames = new Map<string, string>();
    if (reviewerIds.length) {
      const u = await supabase.from("users").select("id, name").in("id", reviewerIds);
      if (u.error) throw u.error;
      for (const x of u.data ?? []) reviewerNames.set(x.id, x.name);
    }
    const orderMap = new Map(orders.map((o) => [String(o.id), o]));
    const cartMap = new Map(carts.map((c) => [String(c.id), c]));
    const me = scopeOf(req).id;
    const calls = list.map((r: any) => {
      const heard = listens.filter((l) => l.recording_id === r.id);
      const review = reviews.find((v) => v.recording_id === r.id);
      const target = r.order_id ? orderMap.get(String(r.order_id)) : r.cart_id ? cartMap.get(String(r.cart_id)) : null;
      return {
        ...mapRow(r),
        kind: kindOf(r),
        customer: target?.customer ?? "",
        product: target?.product_name ?? "",
        recordStatus: target?.status ?? "",
        amount: target?.amount ?? null,
        heardBy: heard.map((l) => ({ userId: l.user_id, name: l.user_name, at: l.last_at })),
        heardByMe: heard.some((l) => l.user_id === me),
        marks: markCounts.get(r.id) ?? 0,
        review: review ? {
          id: review.id, stars: review.star_score, outcome: review.outcome, notes: review.reviewer_notes,
          reviewer: reviewerNames.get(review.reviewer_id) ?? "", at: review.created_at
        } : null
      };
    });
    res.json({ calls, capped: list.length >= 1000 });
  } catch (error) { sendError(res, error, "Could not load Call Listening."); }
});

router.post("/:id/listened", async (req, res) => {
  try {
    if (!(await isCallLeader(req))) { res.json({ ok: true }); return; } // reps hearing their own calls are not tracked
    const { data: row, error } = await supabase.from("call_recordings").select("id").eq("org_id", req.user!.orgId).eq("id", req.params.id).maybeSingle();
    if (error) throw error;
    if (!row) throw httpError(404, "Recording not found.");
    const now = new Date().toISOString();
    const up = await supabase.from("call_recording_listens").upsert({
      recording_id: row.id, user_id: req.user!.id, org_id: req.user!.orgId, user_name: req.user!.name ?? "", last_at: now
    }, { onConflict: "recording_id,user_id" });
    if (up.error) throw up.error;
    res.json({ ok: true });
  } catch (error) { sendError(res, error, "Could not mark the call as heard."); }
});

const reviewSchema = z.object({
  stars: z.number().int().min(1).max(5),
  outcome: z.string().min(1).max(120),
  notes: z.string().max(4000).optional()
});

router.put("/:id/review", async (req, res) => {
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Give the call 1 to 5 stars and pick how it went." }); return; }
  try {
    if (req.user!.readOnly) throw httpError(403, "This account can only look.");
    if (!(await isCallLeader(req))) throw httpError(403, "Only the Owner and leaders can score calls.");
    const { data: rec, error } = await supabase.from("call_recordings").select("id, rep_id, branch_id, started_at, duration_seconds, order_id, cart_id, phone")
      .eq("org_id", req.user!.orgId).eq("id", req.params.id).maybeSingle();
    if (error) throw error;
    if (!rec) throw httpError(404, "Recording not found.");
    if (!rec.rep_id) throw httpError(400, "The rep on this call is no longer in Protohub, so it cannot be scored.");
    let customer = rec.phone;
    if (rec.order_id || rec.cart_id) {
      const t = await supabase.from(rec.order_id ? "orders" : "abandoned_carts").select("customer").eq("id", rec.order_id ?? rec.cart_id).maybeSingle();
      if (t.data?.customer) customer = t.data.customer;
    }
    const fields = {
      star_score: parsed.data.stars, outcome: parsed.data.outcome, reviewer_notes: parsed.data.notes?.trim() || null,
      reviewer_id: req.user!.id
    };
    const existing = await supabase.from("sales_call_reviews").select("id").eq("org_id", req.user!.orgId).eq("recording_id", rec.id).maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data) {
      const upd = await supabase.from("sales_call_reviews").update(fields).eq("id", existing.data.id);
      if (upd.error) throw upd.error;
    } else {
      const ins = await supabase.from("sales_call_reviews").insert({
        ...fields, org_id: req.user!.orgId, branch_id: rec.branch_id, rep_id: rec.rep_id, recording_id: rec.id,
        customer_name: String(customer || "Customer").slice(0, 200), called_at: rec.started_at, duration_seconds: rec.duration_seconds
      });
      if (ins.error) throw ins.error;
    }
    // Tell the rep (not when a leader scores their own call).
    if (rec.rep_id !== req.user!.id) {
      const stars = "★".repeat(parsed.data.stars) + "☆".repeat(5 - parsed.data.stars);
      await tellUser(req.user!.orgId, rec.rep_id, `${req.user!.name ?? "A leader"} scored your call ${stars}`,
        `${parsed.data.outcome}${parsed.data.notes?.trim() ? `: ${parsed.data.notes.trim().slice(0, 140)}` : ""}. Open Call Recording › My calls to listen again.`);
    }
    // Scoring a call means it was heard.
    await supabase.from("call_recording_listens").upsert({
      recording_id: rec.id, user_id: req.user!.id, org_id: req.user!.orgId, user_name: req.user!.name ?? "", last_at: new Date().toISOString()
    }, { onConflict: "recording_id,user_id" });
    res.json({ ok: true });
  } catch (error) { sendError(res, error, "Could not save the score."); }
});

// ── The phone checks in (every few minutes while Protohub is open) ──────────
const checkinSchema = z.object({
  device: z.string().max(120).default(""),
  androidVersion: z.string().max(20).default(""),
  appVersion: z.string().max(20).default(""),
  recorderOn: z.boolean(),
  switchedOn: z.boolean(),
  micOk: z.boolean(),
  phoneOk: z.boolean(),
  callLogOk: z.boolean(),
  batteryOk: z.boolean().nullable().default(null),
  autostartDone: z.boolean().default(false),
  waiting: z.number().int().min(0).max(100000).default(0),
  failed: z.number().int().min(0).max(100000).default(0),
  lastError: z.string().max(300).optional(),
  lastRecordingAt: z.string().datetime().nullable().optional()
});

router.post("/checkin", async (req, res) => {
  const parsed = checkinSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const d = parsed.data;
    const { error } = await supabase.from("call_recorder_phones").upsert({
      user_id: req.user!.id, org_id: req.user!.orgId, user_name: req.user!.name ?? "",
      device: d.device, android_version: d.androidVersion, app_version: d.appVersion,
      recorder_on: d.recorderOn, switched_on: d.switchedOn, mic_ok: d.micOk, phone_ok: d.phoneOk, call_log_ok: d.callLogOk,
      battery_ok: d.batteryOk, autostart_done: d.autostartDone, waiting: d.waiting, failed: d.failed,
      last_error: d.lastError?.trim() || null, last_recording_at: d.lastRecordingAt ?? null, checked_at: new Date().toISOString()
    }, { onConflict: "user_id" });
    if (error) throw error;
    res.json({ ok: true });
  } catch (error) { sendError(res, error, "Could not check in."); }
});

// ── Leaders: every phone with the recorder, and whether it is working ───────
router.get("/phones", async (req, res) => {
  try {
    if (!(await isCallLeader(req))) throw httpError(403, "Only the Owner and leaders can see the phones.");
    const orgId = req.user!.orgId;
    const [phones, pauses] = await Promise.all([
      supabase.from("call_recorder_phones").select("*").eq("org_id", orgId).order("checked_at", { ascending: false }),
      supabase.from("call_recording_pauses").select("user_id").eq("org_id", orgId).eq("paused", true)
    ]);
    if (phones.error) throw phones.error;
    if (pauses.error) throw pauses.error;
    const ids = (phones.data ?? []).map((p: any) => p.user_id);
    const users = ids.length ? await supabase.from("users").select("id, name, role, active").in("id", ids) : { data: [], error: null };
    if (users.error) throw users.error;
    const userMap = new Map((users.data ?? []).map((u: any) => [u.id, u]));
    const paused = new Set((pauses.data ?? []).map((p: any) => p.user_id));
    const now = Date.now();
    const list = (phones.data ?? [])
      .filter((p: any) => userMap.get(p.user_id)?.active !== false)
      .map((p: any) => {
        const u: any = userMap.get(p.user_id);
        const check = {
          recorderOn: p.recorder_on, switchedOn: p.switched_on, micOk: p.mic_ok, phoneOk: p.phone_ok, callLogOk: p.call_log_ok,
          batteryOk: p.battery_ok, autostartDone: p.autostart_done, failed: p.failed, checkedAt: p.checked_at
        };
        const { health, reasons } = phoneHealth(check, paused.has(p.user_id), now);
        return {
          userId: p.user_id, name: u?.name ?? p.user_name, role: u?.role ?? "", device: p.device, androidVersion: p.android_version,
          appVersion: p.app_version, ...check, waiting: p.waiting, lastError: p.last_error, lastRecordingAt: p.last_recording_at,
          firstSeenAt: p.first_seen_at, health, reasons, leader: LEADER_ROLES.includes(u?.role ?? "")
        };
      });
    // Callers who have never checked in: the recorder is not set up on their phone yet.
    const seen = new Set((phones.data ?? []).map((p: any) => p.user_id));
    const callers = await supabase.from("users").select("id, name, role, extra_pages, is_demo")
      .eq("org_id", orgId).eq("active", true).in("role", CALLER_ROLES);
    if (callers.error) throw callers.error;
    const notSetUp = (callers.data ?? [])
      .filter((u: any) => !u.is_demo && !seen.has(u.id))
      .map((u: any) => ({ userId: u.id, name: u.name, role: u.role, hasPage: Array.isArray(u.extra_pages) && u.extra_pages.includes("Call Recording") }))
      .sort((a: any, b: any) => Number(a.hasPage) - Number(b.hasPage) || String(a.name).localeCompare(String(b.name)));
    // Everyone Call Recording is turned on for, and whether it is on or off (paused) for them.
    const recordingReps = (callers.data ?? [])
      .filter((u: any) => !u.is_demo && Array.isArray(u.extra_pages) && u.extra_pages.includes("Call Recording"))
      .map((u: any) => ({ userId: u.id, name: u.name, role: u.role, on: !paused.has(u.id) }))
      .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
    res.json({ phones: list, notSetUp, recordingReps, canGrant: scopeOf(req).role === "Owner" && !req.user!.readOnly });
  } catch (error) { sendError(res, error, "Could not load the phones."); }
});

// ── Leaders: calls reps logged as a conversation vs calls recorded ──────────
router.get("/coverage", async (req, res) => {
  try {
    if (!(await isCallLeader(req))) throw httpError(403, "Only the Owner and leaders can see this.");
    const day = typeof req.query.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.day) ? req.query.day : "";
    if (!day) throw httpError(400, "Pick a day.");
    res.json({ day, reps: await coverageForDay(req.user!.orgId, day) });
  } catch (error) { sendError(res, error, "Could not compare logged and recorded calls."); }
});

// ── Owner: give reps the Call Recording page (and tell them to set it up) ──
router.post("/reps/enable", async (req, res) => {
  const parsed = z.object({ userIds: z.array(z.string().uuid()).min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Pick at least one rep." }); return; }
  try {
    if (req.user!.readOnly) throw httpError(403, "This account can only look.");
    if (scopeOf(req).role !== "Owner") throw httpError(403, "Only the Owner can give people pages.");
    const orgId = req.user!.orgId;
    const { data: users, error } = await supabase.from("users").select("id, name, role, extra_pages")
      .eq("org_id", orgId).eq("active", true).in("id", parsed.data.userIds);
    if (error) throw error;
    let added = 0;
    for (const u of users ?? []) {
      const pages: string[] = Array.isArray(u.extra_pages) ? u.extra_pages : [];
      if (!pages.includes("Call Recording")) {
        const upd = await supabase.from("users").update({ extra_pages: [...pages, "Call Recording"] }).eq("id", u.id).eq("org_id", orgId);
        if (upd.error) throw upd.error;
        added += 1;
      }
      await tellUser(orgId, u.id, "Set up call recording on your phone",
        "Open the Protohub app on your Android phone, go to Call Recording and finish every step. It takes about 2 minutes.");
    }
    res.json({ ok: true, added, told: (users ?? []).length });
  } catch (error) { sendError(res, error, "Could not turn on Call Recording for them."); }
});

// ── Anyone: my own recorded calls, with the score and notes leaders left ────
router.get("/mine", async (req, res) => {
  try {
    const me = scopeOf(req).id;
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data: rows, error } = await supabase.from("call_recordings").select("*")
      .eq("org_id", req.user!.orgId).eq("rep_id", me).eq("status", "ready").gte("started_at", since)
      .order("started_at", { ascending: false }).limit(200);
    if (error) throw error;
    const list = rows ?? [];
    const ids = list.map((r: any) => r.id);
    const [reviews, marks] = ids.length ? await Promise.all([
      supabase.from("sales_call_reviews").select("recording_id, star_score, outcome, reviewer_notes, reviewer_id, created_at").in("recording_id", ids),
      supabase.from("call_recording_marks").select("*").in("recording_id", ids).order("at_seconds")
    ]) : [{ data: [], error: null }, { data: [], error: null }] as any[];
    if (reviews.error) throw reviews.error;
    if (marks.error) throw marks.error;
    const reviewerIds = [...new Set((reviews.data ?? []).map((r: any) => r.reviewer_id).filter(Boolean))];
    const names = new Map<string, string>();
    if (reviewerIds.length) {
      const u = await supabase.from("users").select("id, name").in("id", reviewerIds);
      for (const x of u.data ?? []) names.set(x.id, x.name);
    }
    const orderIds = [...new Set(list.map((r: any) => r.order_id).filter(Boolean))];
    const cartIds = [...new Set(list.map((r: any) => r.cart_id).filter(Boolean))];
    const [orders, carts] = await Promise.all([
      orderIds.length ? supabase.from("orders").select("id, customer").in("id", orderIds) : Promise.resolve({ data: [] as any[] }),
      cartIds.length ? supabase.from("abandoned_carts").select("id, customer").in("id", cartIds) : Promise.resolve({ data: [] as any[] })
    ]);
    const who = new Map<string, string>([...(orders.data ?? []), ...(carts.data ?? [])].map((x: any) => [String(x.id), x.customer ?? ""]));
    res.json({
      calls: list.map((r: any) => {
        const v = (reviews.data ?? []).find((x: any) => x.recording_id === r.id);
        return {
          ...mapRow(r),
          kind: kindOf(r),
          customer: who.get(String(r.order_id ?? r.cart_id ?? "")) ?? "",
          review: v ? { stars: v.star_score, outcome: v.outcome, notes: v.reviewer_notes, reviewer: names.get(v.reviewer_id) ?? "", at: v.created_at } : null,
          marks: (marks.data ?? []).filter((m: any) => m.recording_id === r.id).map(mapMark)
        };
      })
    });
  } catch (error) { sendError(res, error, "Could not load your calls."); }
});

// ── Marked moments ──────────────────────────────────────────────────────────
async function recordingYouCanHear(req: Request, id: string) {
  const { data: row, error } = await supabase.from("call_recordings").select("id, rep_id, status, started_at")
    .eq("org_id", req.user!.orgId).eq("id", id).maybeSingle();
  if (error) throw error;
  if (!row || row.status !== "ready") throw httpError(404, "Recording not found.");
  const leader = await isCallLeader(req);
  if (!leader && row.rep_id !== scopeOf(req).id) throw httpError(403, "Only leaders and the rep on the call can see this.");
  return { row, leader };
}
const mapMark = (m: any) => ({ id: m.id, atSeconds: Number(m.at_seconds), note: m.note, by: m.created_by_name, byId: m.created_by, at: m.created_at });

router.get("/:id/marks", async (req, res) => {
  try {
    const { row } = await recordingYouCanHear(req, req.params.id);
    const { data, error } = await supabase.from("call_recording_marks").select("*").eq("recording_id", row.id).order("at_seconds");
    if (error) throw error;
    res.json({ marks: (data ?? []).map(mapMark) });
  } catch (error) { sendError(res, error, "Could not load the marked moments."); }
});

router.post("/:id/marks", async (req, res) => {
  const parsed = z.object({ atSeconds: z.number().min(0).max(36000), note: z.string().trim().min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Write a short note for this moment (up to 500 letters)." }); return; }
  try {
    if (req.user!.readOnly) throw httpError(403, "This account can only look.");
    const { row, leader } = await recordingYouCanHear(req, req.params.id);
    if (!leader) throw httpError(403, "Only the Owner and leaders can mark moments.");
    const { data, error } = await supabase.from("call_recording_marks").insert({
      org_id: req.user!.orgId, recording_id: row.id, at_seconds: Math.round(parsed.data.atSeconds * 10) / 10,
      note: parsed.data.note, created_by: req.user!.id, created_by_name: req.user!.name ?? ""
    }).select("*").single();
    if (error) throw error;
    if (row.rep_id && row.rep_id !== req.user!.id) {
      const secs = Math.floor(parsed.data.atSeconds);
      await tellUser(req.user!.orgId, row.rep_id, `${req.user!.name ?? "A leader"} left a note on your call`,
        `At ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}: ${parsed.data.note.slice(0, 160)}`);
    }
    res.json({ mark: mapMark(data) });
  } catch (error) { sendError(res, error, "Could not save the moment."); }
});

router.delete("/marks/:markId", async (req, res) => {
  try {
    if (req.user!.readOnly) throw httpError(403, "This account can only look.");
    if (!(await isCallLeader(req))) throw httpError(403, "Only the Owner and leaders can remove marked moments.");
    const { data: mark, error } = await supabase.from("call_recording_marks").select("id, created_by")
      .eq("org_id", req.user!.orgId).eq("id", req.params.markId).maybeSingle();
    if (error) throw error;
    if (!mark) throw httpError(404, "That moment was already removed.");
    if (mark.created_by && mark.created_by !== req.user!.id && scopeOf(req).role !== "Owner") throw httpError(403, "Only the person who marked it, or the Owner, can remove it.");
    const del = await supabase.from("call_recording_marks").delete().eq("id", mark.id);
    if (del.error) throw del.error;
    res.json({ ok: true });
  } catch (error) { sendError(res, error, "Could not remove the moment."); }
});

// ── Leaders: who is paused ──────────────────────────────────────────────────
router.get("/pauses", async (req, res) => {
  try {
    if (!(await isCallLeader(req))) throw httpError(403, "Only leaders can see this.");
    const { data, error } = await supabase.from("call_recording_pauses").select("user_id, paused, changed_by, changed_at")
      .eq("org_id", req.user!.orgId).eq("paused", true);
    if (error) throw error;
    res.json({ paused: (data ?? []).map((r: any) => ({ userId: r.user_id, changedBy: r.changed_by, changedAt: r.changed_at })) });
  } catch (error) { sendError(res, error, "Could not load who is paused."); }
});

router.put("/reps/:userId/pause", async (req, res) => {
  const parsed = z.object({ paused: z.boolean() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    if (req.user!.readOnly) throw httpError(403, "This account can only look.");
    if (!(await isCallLeader(req))) throw httpError(403, "Only the Owner and leaders can pause recording.");
    const { data: user, error: userError } = await supabase.from("users").select("id").eq("org_id", req.user!.orgId).eq("id", req.params.userId).maybeSingle();
    if (userError) throw userError;
    if (!user) throw httpError(404, "That person is not in this company.");
    const { error } = await supabase.from("call_recording_pauses").upsert({
      org_id: req.user!.orgId, user_id: req.params.userId, paused: parsed.data.paused,
      changed_by: req.user!.name ?? "", changed_at: new Date().toISOString()
    }, { onConflict: "org_id,user_id" });
    if (error) throw error;
    res.json({ ok: true, paused: parsed.data.paused });
  } catch (error) { sendError(res, error, "Could not change recording."); }
});

/** Daily: delete recordings older than 60 days (file first, then the row). */
export async function deleteOldCallRecordings(): Promise<number> {
  let removed = 0;
  for (let round = 0; round < 20; round += 1) {
    const { data, error } = await supabase.from("call_recordings").select("id, storage_path")
      .lt("delete_after", new Date().toISOString()).limit(100);
    if (error) throw error;
    if (!data || data.length === 0) break;
    const paths = data.map((r: any) => r.storage_path).filter((p: string) => p && p !== "pending");
    if (paths.length) {
      const rm = await supabase.storage.from(BUCKET).remove(paths);
      if (rm.error) throw rm.error;
    }
    const del = await supabase.from("call_recordings").delete().in("id", data.map((r: any) => r.id));
    if (del.error) throw del.error;
    removed += data.length;
  }
  // Uploads that never finished in 2 days: drop them so the phone can try again.
  const stuck = await supabase.from("call_recordings").select("id, storage_path")
    .eq("status", "uploading").lt("created_at", new Date(Date.now() - 2 * 86400000).toISOString()).limit(500);
  if (stuck.error) throw stuck.error;
  if (stuck.data && stuck.data.length) {
    const paths = stuck.data.map((r: any) => r.storage_path).filter((p: string) => p && p !== "pending");
    if (paths.length) await supabase.storage.from(BUCKET).remove(paths);
    const del = await supabase.from("call_recordings").delete().in("id", stuck.data.map((r: any) => r.id));
    if (del.error) throw del.error;
  }
  return removed;
}

export default router;
