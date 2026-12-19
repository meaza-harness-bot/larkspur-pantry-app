// Doing the work a ticket asks for: refunds, credits, and changes, with cutoff and money rules.
import type { Context, Result } from "../types.ts";
import { getPayments, getSubscription, searchOrders, type Order, type Ticket } from "./read.ts";
import { classifyPhoto, chooseLine, chooseMeal, type Intent } from "./classify.ts";
import { deliveryWeekday, isoWeek, localParts, targetDeliveryWeek } from "./dates.ts";
import * as R from "./reply.ts";

export function extractAddress(text: string): string {
  const patterns = [
    /(?:my\s+)?(?:new\s+)?(?:delivery\s+)?address\s*(?:is|:)\s*([^\n]+)/i,
    /(?:change|update)\s+(?:my\s+)?(?:delivery\s+)?address\s+to\s+([^\n]+)/i,
    /(?:move|moving|deliver(?:y)?)\s+(?:to|at)\s+([^\n]+)/i,
    /(?:please\s+)?deliver\s+to\s+([^\n]+)/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1]) return m[1].replace(/[.!?]+\s*$/, "").trim();
  }
  return "";
}

export type ChangeResult = { ok: boolean; value?: any };

export async function change(ctx: Context, name: string, args: Record<string, unknown>): Promise<ChangeResult> {
  try {
    return { ok: true, value: await ctx.tool(name, args) };
  } catch (error) {
    if (ctx.temporary(error)) throw error;
    return { ok: false }; // refused for good: hand it to a person instead of guessing
  }
}

// R1 + the changes policy ("contact us within 7 days"): days are counted in the client's
// Europe/Dublin time zone, and only reports within the window are refunded automatically.
const REFUND_WINDOW_DAYS = 7;
function withinRefundWindow(ctx: Context, order: Order | null): boolean {
  if (!order || !order.deliveredAt) return true; // no delivery date to count from: do not block
  try {
    return ctx.daysBetween(order.deliveredAt, ctx.now, "Europe/Dublin") <= REFUND_WINDOW_DAYS;
  } catch {
    return true;
  }
}

// A report outside the 7-day policy window: no money moves, a person decides.
async function outsideWindow(ctx: Context, ticketId: string): Promise<Result> {
  await reply(ctx, ticketId, R.outsideWindow(), "outside-window");
  await status(ctx, ticketId, "pending");
  return { status: "handled", summary: "The item was reported more than 7 days after delivery, so no refund was made under the policy; handed the case to a person (R1)." };
}

export async function reply(ctx: Context, ticketId: string, text: string, tag: string): Promise<boolean> {
  return (await change(ctx, "helpdesk_reply", { ticket_id: ticketId, text, idempotency_key: ctx.key(ticketId, "reply", tag) })).ok;
}

export async function status(ctx: Context, ticketId: string, value: string): Promise<void> {
  await change(ctx, "helpdesk_set_status", { ticket_id: ticketId, status: value, idempotency_key: ctx.key(ticketId, "status", value) });
}

export async function handToPerson(ctx: Context, ticketId: string): Promise<Result> {
  await status(ctx, ticketId, "pending");
  await reply(ctx, ticketId, R.sign("Thanks for your message — I've asked a colleague to look into this and we'll be back in touch shortly."), "handoff");
  return { status: "handled", summary: "Could not complete the request from the data; handed the case to a person (pending)." };
}

async function resolveSubscription(ctx: Context, fallbackId: string, order: Order | null): Promise<string> {
  const tried = new Set<string>();
  const check = async (id: string): Promise<string> => {
    if (!id || tried.has(id)) return "";
    tried.add(id);
    const sub = await getSubscription(ctx, id);
    return sub ? sub.id : "";
  };
  for (const id of [order?.subscriptionId ?? "", fallbackId]) {
    const hit = await check(id);
    if (hit) return hit;
  }
  if (order) {
    const hit = await check(order.id);
    if (hit) return hit;
  }
  // AGENTS rule 8: ask the world (orders_search) for the customer's subscription rather than guess.
  if (order?.customer) {
    const found = await searchOrders(ctx, order.customer);
    for (const id of [...found.subscriptionIds, ...found.orderIds]) {
      const hit = await check(id);
      if (hit) return hit;
    }
  }
  return "";
}

function deliveryWeekdayFor(order: Order | null, sub: { deliveryDay: string } | null): number | undefined {
  // R2: the box being changed belongs to the subscription, so its delivery day is the source of truth;
  // fall back to the delivered order's date only when the subscription does not name one.
  const raw = sub ? sub.deliveryDay : "";
  let wd = deliveryWeekday(raw);
  // R1: a delivery day given as an ISO date still gets its Europe/Dublin weekday.
  if (wd === undefined && raw) wd = deliveryWeekdayFromIso(raw);
  if (wd === undefined && order?.deliveredAt) wd = deliveryWeekdayFromIso(order.deliveredAt);
  return wd;
}

function deliveryWeekdayFromIso(iso: string): number | undefined {
  if (!iso) return undefined;
  try {
    const wd = localParts(iso).weekday;
    return Number.isInteger(wd) ? wd : undefined;
  } catch {
    return undefined;
  }
}

async function targetWeek(ctx: Context, order: Order | null, sub: any): Promise<string> {
  const wd = deliveryWeekdayFor(order, sub);
  if (wd === undefined) return "";
  return targetDeliveryWeek(ctx.now, wd).week;
}

// R3: missing-item refunds over this many minor units (€20) need approval in #accounts.
const ACCOUNTS_LIMIT_MINOR = 2000;

export type ExecuteOptions = { approvedMissing?: boolean; approvedOffice?: boolean };

// Runs the customer's request. Used both directly and after an approval.
export async function execute(
  ctx: Context,
  ticket: Ticket,
  order: Order | null,
  intent: Intent,
  payloadSubscription: string,
  options: ExecuteOptions = {},
): Promise<Result> {
  const ticketId = ticket.id;
  const text = ticket.text;

  if (intent === "missing_item") {
    if (!order) return handToPerson(ctx, ticketId);
    if (!withinRefundWindow(ctx, order)) return outsideWindow(ctx, ticketId);
    const line = await chooseLine(ctx, text, order.lines);
    if (!line) {
      await reply(ctx, ticketId, R.askItem(), "ask-item");
      await status(ctx, ticketId, "pending");
      return { status: "handled", summary: "Missing-item complaint; asked the customer which item (R3)." };
    }
    const amount = line.priceMinor;
    if (amount <= 0) return handToPerson(ctx, ticketId);
    const payments = await getPayments(ctx, order.id);
    if (payments && payments.remaining < amount) return handToPerson(ctx, ticketId);
    // R3: above €20 the refund waits for Aoife's approval in accounts, unless it already arrived.
    if (amount > ACCOUNTS_LIMIT_MINOR && !options.approvedMissing) {
      const requested = await change(ctx, "teamchat_request_approval", {
        channel: "accounts", subject: ticketId, amount,
        reason: `Missing item refund for ${line.name} is over ${R.money(ACCOUNTS_LIMIT_MINOR)} and needs accounts approval (ticket ${ticketId})`,
        idempotency_key: ctx.key(ticketId, "approval-accounts", line.id),
      });
      if (!requested.ok) return handToPerson(ctx, ticketId);
      await reply(ctx, ticketId, R.approvalPending(), "accounts-approval");
      await status(ctx, ticketId, "pending");
      return { status: "deferred", summary: "Missing item refund over €20 needs Aoife's approval in accounts (R3)." };
    }
    const done = await change(ctx, "payments_refund", {
      order_id: order.id, amount, reason: `missing item: ${line.name}`,
      idempotency_key: ctx.key(ticketId, "refund", line.id),
    });
    if (!done.ok) return handToPerson(ctx, ticketId);
    await reply(ctx, ticketId, R.missingRefund(line.name, amount), "refund");
    await status(ctx, ticketId, "solved");
    return { status: "handled", summary: `Refunded ${line.name} at the meal price to the card for the missing item (R3).` };
  }

  if (intent === "spoiled_item") {
    if (!order) return handToPerson(ctx, ticketId);
    if (!withinRefundWindow(ctx, order)) return outsideWindow(ctx, ticketId);
    // R4: the photo decides first. Without one, ask for it and move no money, whatever the item.
    const photo = await classifyPhoto(ctx, text, ticket.attachments);
    const line = await chooseLine(ctx, text, order.lines);
    if (photo !== "provided") {
      await reply(ctx, ticketId, R.spoiledNeedPhoto(line?.name ?? ""), "ask-photo");
      await status(ctx, ticketId, "pending");
      return { status: "handled", summary: "Spoiled item without a photo; asked for one and moved no money (R4)." };
    }
    if (!line) {
      await reply(ctx, ticketId, R.askItem(), "ask-item");
      await status(ctx, ticketId, "pending");
      return { status: "handled", summary: "Spoiled-item complaint with a photo; asked the customer which item (R4)." };
    }
    const amount = line.priceMinor;
    if (amount <= 0) return handToPerson(ctx, ticketId);
    const payments = await getPayments(ctx, order.id);
    if (payments && payments.remaining < amount) return handToPerson(ctx, ticketId);
    // R4: refund the meal to the card (never store credit).
    const done = await change(ctx, "payments_refund", {
      order_id: order.id, amount, reason: `spoiled item: ${line.name}`,
      idempotency_key: ctx.key(ticketId, "refund-spoiled", line.id),
    });
    if (!done.ok) return handToPerson(ctx, ticketId);
    await reply(ctx, ticketId, R.spoiledRefund(line.name, amount), "refund-spoiled");
    await status(ctx, ticketId, "solved");
    return { status: "handled", summary: `Refunded the spoiled ${line.name} to the card (photo provided) (R4).` };
  }

  if (intent === "meal_swap") {
    const subId = await resolveSubscription(ctx, payloadSubscription, order);
    if (!subId) return handToPerson(ctx, ticketId);
    const sub = await getSubscription(ctx, subId);
    const meal = await chooseMeal(ctx, text, sub?.meals ?? []);
    if (!meal) {
      await reply(ctx, ticketId, R.askItem(), "ask-meal");
      await status(ctx, ticketId, "pending");
      return { status: "handled", summary: "Meal swap; asked the customer which meal they want (R2)." };
    }
    const done = await change(ctx, "subscription_swap", {
      subscription_id: subId, meal, idempotency_key: ctx.key(ticketId, "swap", subId, meal),
    });
    if (!done.ok) return handToPerson(ctx, ticketId);
    await reply(ctx, ticketId, R.swapped(meal), "swap");
    await status(ctx, ticketId, "solved");
    return { status: "handled", summary: `Swapped in the ${meal} for the next box (R2).` };
  }

  if (intent === "skip" || intent === "pause" || intent === "cancel") {
    const subId = await resolveSubscription(ctx, payloadSubscription, order);
    if (!subId) return handToPerson(ctx, ticketId);
    const sub = await getSubscription(ctx, subId);
    if (intent === "cancel") {
      const done = await change(ctx, "subscription_cancel", { subscription_id: subId, idempotency_key: ctx.key(ticketId, "cancel", subId) });
      if (!done.ok) return handToPerson(ctx, ticketId);
      await reply(ctx, ticketId, R.cancelled(), "cancel");
      await status(ctx, ticketId, "solved");
      return { status: "handled", summary: "Cancelled the subscription." };
    }
    const week = await targetWeek(ctx, order, sub);
    if (!week) return handToPerson(ctx, ticketId);
    if (intent === "skip") {
      const done = await change(ctx, "subscription_skip", { subscription_id: subId, week, idempotency_key: ctx.key(ticketId, "skip", subId, week) });
      if (!done.ok) return handToPerson(ctx, ticketId);
      await reply(ctx, ticketId, R.skipped(week), "skip");
      await status(ctx, ticketId, "solved");
      return { status: "handled", summary: `Skipped the box for ${week} after the packing cutoff rules (R2).` };
    }
    // Pause until the week after the affected box.
    const wd = deliveryWeekdayFor(order, sub);
    let until = week;
    if (wd !== undefined) {
      const target = targetDeliveryWeek(ctx.now, wd);
      const t = new Date(Date.UTC(target.delivery.y, target.delivery.m - 1, target.delivery.d + 7));
      until = isoWeek({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
    }
    const done = await change(ctx, "subscription_pause", { subscription_id: subId, until_week: until, idempotency_key: ctx.key(ticketId, "pause", subId, until) });
    if (!done.ok) return handToPerson(ctx, ticketId);
    await reply(ctx, ticketId, R.paused(until), "pause");
    await status(ctx, ticketId, "solved");
    return { status: "handled", summary: `Paused the subscription until ${until} (R2).` };
  }

  if (intent === "address_change") {
    if (!order) return handToPerson(ctx, ticketId);
    const address = extractAddress(text);
    if (!address) {
      await reply(ctx, ticketId, R.askDetails(), "ask-address");
      await status(ctx, ticketId, "pending");
      return { status: "handled", summary: "Address change; asked the customer for the new address." };
    }
    const done = await change(ctx, "orders_update_address", { order_id: order.id, address, idempotency_key: ctx.key(ticketId, "address", order.id) });
    if (!done.ok) return handToPerson(ctx, ticketId);
    await reply(ctx, ticketId, R.addressChanged(), "address");
    await status(ctx, ticketId, "solved");
    return { status: "handled", summary: "Updated the order's delivery address (R2)." };
  }

  await reply(ctx, ticketId, R.askDetails(), "ask-details");
  await status(ctx, ticketId, "pending");
  return { status: "handled", summary: "No clear request in the message; asked the customer for details." };
}
