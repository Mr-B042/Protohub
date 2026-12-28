import { Router } from "express";
import { z } from "zod";
import { humanFieldErrors } from "../lib/validation-message.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { FEATURE_SWITCHES, featureSwitches, setFeatureSwitch } from "../lib/feature-switches.js";

/**
 * Speed switches (Phase 3A, 28 Dec 2026). Everyone signed in may read them;
 * only the Owner flips them (the read-only bot's writes are refused by auth).
 */
const router = Router();
router.use(requireAuth);

router.get("/", async (req, res) => {
  try {
    res.json(await featureSwitches(req.user!.orgId));
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not load the speed switches." });
  }
});

const SwitchSchema = z.object({
  key: z.enum(FEATURE_SWITCHES.map((row) => row.key) as [string, ...string[]]),
  on: z.boolean()
}).strict();

router.put("/", requireRole("Owner"), async (req, res) => {
  const parsed = SwitchSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: humanFieldErrors(parsed.error) }); return; }
  try {
    const result = await setFeatureSwitch(req.user!.orgId, parsed.data.key as any, parsed.data.on, req.user!.id, req.user!.name ?? "Owner");
    if (!result.ready) { res.status(503).json({ error: "Speed switches are not set up on the database yet. Ask for migration 402 to be applied." }); return; }
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error?.message ?? "Could not change that switch. Try again." });
  }
});

export default router;
