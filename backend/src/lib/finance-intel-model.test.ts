import { test } from "node:test";
import assert from "node:assert/strict";
import { moveEffect, netChange } from "./finance-intel-model.js";

const row = (type: string, qty: number, extra: Partial<{ sourceScope: string; destinationScope: string; fromAgentLocationId: string }> = {}) => ({
  type, qty, sourceScope: extra.sourceScope ?? null, destinationScope: extra.destinationScope ?? null, fromAgentLocationId: extra.fromAgentLocationId ?? null
});

test("supplier goods add to the network; deliveries take off", () => {
  assert.equal(netChange(moveEffect(row("Stock Added", 300, { destinationScope: "warehouse" }))), 300);
  assert.equal(netChange(moveEffect(row("Order Fulfilled", 3, { sourceScope: "agent_location" }))), -3);
  assert.equal(moveEffect(row("Order Fulfilled", 3)).delivered, 3);
});

test("corrections keep their own sign; put-backs add", () => {
  assert.equal(netChange(moveEffect(row("Correction", -10))), -10);
  assert.equal(netChange(moveEffect(row("Correction", 1))), 1);
  assert.equal(netChange(moveEffect(row("Status Reversal", 2))), 2);
});

test("moves inside the network leave the total alone", () => {
  const sent = moveEffect(row("Distributed to Agent", 30, { sourceScope: "warehouse", destinationScope: "agent_location" }));
  assert.equal(sent.toAgents, 30);
  assert.equal(netChange(sent), 0);
  const back = moveEffect(row("Return", 103, { sourceScope: "agent_location", destinationScope: "warehouse" }));
  assert.equal(back.toWarehouse, 103);
  assert.equal(netChange(back), 0);
  assert.equal(netChange(moveEffect(row("Waybill In", 2, { destinationScope: "agent_location" }))), 0);
});

test("only warehouse waybills count as sent to agents", () => {
  assert.equal(moveEffect(row("Waybill Out", 12, { sourceScope: "warehouse" })).toAgents, 12);
  assert.equal(moveEffect(row("Waybill Out", 5, { sourceScope: "agent_location", fromAgentLocationId: "hub-1" })).toAgents, 0);
});

import { hubEffects } from "./finance-intel-model.js";
const hub = (type: string, qty: number, from: string | null, to: string | null) => ({ type, qty, sourceScope: null, destinationScope: null, fromAgentLocationId: from, toAgentLocationId: to });

test("a hub-to-hub waybill leaves one hub and arrives at the other, no sale", () => {
  assert.deepEqual(hubEffects(hub("Waybill Out", 20, "abuja", null)).map(([h, e]) => [h, e.sentOut, e.delivered]), [["abuja", 20, 0]]);
  assert.deepEqual(hubEffects(hub("Waybill In", 20, null, "kano")).map(([h, e]) => [h, e.received, e.delivered]), [["kano", 20, 0]]);
});

test("deliveries, returns and corrections land on the right hub", () => {
  assert.equal(hubEffects(hub("Order Fulfilled", 3, "lagos", null))[0][1].delivered, 3);
  assert.equal(hubEffects(hub("Return", 30, "ogun", null))[0][1].returned, 30);
  assert.equal(hubEffects(hub("Correction", -2, null, "imo"))[0][1].adjust, -2);
  assert.deepEqual(hubEffects(hub("Stock Added", 300, null, null)), []);
});
