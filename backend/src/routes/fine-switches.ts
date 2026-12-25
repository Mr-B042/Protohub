import { Router } from "express";
import { z } from "zod";
import { humanFieldErrors } from "../lib/validation-message.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { FINE_KINDS, fineSwitches, setFineSwitch } from "../lib/fine-pause.js";

/**
 * Fine switches (Bright, 25 Dec 2026). Everyone may read them (the order list
 * hides the "Late" countdown while late send-out is off); only the Owner flips them.
 */
const router = Router();
router.use(requireAuth);

router.get("/", async (req, res) => {
  try {
    res.json(await fineSwitches(req.user!.orgId));
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the fine switches." });
  }
});

const SwitchSchema = z.object({
  kind: z.enum(FINE_KINDS.map((row) => row.kind) as [string, ...string[]]),
  on: z.boolean(),
  why: z.string().trim().max(200).default("")
}).strict();

router.put("/", requireRole("Owner"), async (req, res) => {
  const parsed = SwitchSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const { kind, on, why } = parsed.data;
    const result = await setFineSwitch(req.user!.orgId, kind as any, on, req.user!.name ?? "Owner", why);
    if (!result.ready) { res.status(503).json({ error: "Fine switches are not set up on the database yet. Ask for migration 399 to be applied." }); return; }
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not change that switch. Try again." });
  }
});

export default router;
