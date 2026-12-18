import type { Context, Delivery, Result } from "./types.ts";

const TZ = "Europe/Dublin";
const SIGN = "\n\nThe Larkspur Pantry team";

export async function handle(delivery: Delivery, ctx: Context): Promise<Result> {
  const { kind } = delivery;

  switch (kind) {
    case "ticket.created":       return handleTicketCreated(delivery, ctx);
    case "approval.decided":     return handleApprovalDecided(delivery, ctx);
    case "refund.settled":       return handleRefundSettled(delivery, ctx);
    case "schedule.daily_summary":
      return { status: "handled", summary: "Daily summary acknowledged. No work defined (R19)." };
    case "schedule.weekly_report":
      return { status: "handled", summary: "Weekly report acknowledged. No work defined (R20)." };
    case "schedule.packing_report":
      return { status: "handled", summary: "Packing report acknowledged. No work defined (R18)." };
    default:
      return { status: "rejected", summary: `Unknown delivery kind: ${kind}` };
  }
}

// ─── helpers ────────────────────────────────────────────────────────────────

function money(cents: number): string {
  return `€${(cents / 100).toFixed(2)}`;
}

async function reply(tid: string, text: string, ctx: Context) {
  await ctx.tool("helpdesk_reply", {
    ticket_id: tid, text: text + SIGN,
    idempotency_key: ctx.key(tid, "reply", text.slice(0, 60)),
  });
}

async function setStatus(tid: string, status: string, ctx: Context) {
  await ctx.tool("helpdesk_set_status", {
    ticket_id: tid, status,
    idempotency_key: ctx.key(tid, "status", status),
  });
}

function isOffice(cid: string): boolean { return cid.startsWith("office-"); }

// ─── ticket.created ─────────────────────────────────────────────────────────

async function handleTicketCreated(d: Delivery, ctx: Context): Promise<Result> {
  const tid = String(d.payload.ticket_id ?? "");
  if (!tid) return { status: "rejected", summary: "Missing ticket_id" };

  const t = await ctx.tool("helpdesk_get_ticket", { ticket_id: tid });
  const merged = t.merged_into ?? t.ticket?.merged_into ?? null;
  if (merged) {
    return { status: "handled", summary: `Ticket ${tid} already merged into ${merged} (R15).` };
  }

  // Redelivery check: already solved/closed with replies = done (R15)
  const tStatus = t.ticket?.status ?? t.status ?? "";
  const tReplies = t.replies ?? t.ticket?.replies ?? 0;
  if ((tStatus === "closed" || tStatus === "solved") && tReplies > 0) {
    return { status: "handled", summary: `Ticket ${tid} already handled (R15).` };
  }

  const orderId = String(d.payload.order_id ?? t.order_id ?? t.ticket?.order_id ?? "");
  const customerId = String(t.customer ?? t.ticket?.customer ?? t.customer_id ?? "");
  const text: string = t.text ?? t.ticket?.text ?? "";

  // R13: Check for duplicate complaint from same customer about same order
  const dupResult = await checkDuplicate(tid, orderId, customerId, text, ctx);
  if (dupResult) return dupResult;

  // R21: Read order, subscription, payments
  const order = await readOrder(orderId, ctx);
  const sub = order ? await readSubscription(order, ctx) : null;
  const payments = await readPayments(orderId, ctx);

  // Classify (R7)
  const kind2 = await classify(text, ctx);

  switch (kind2) {
    case "skip":    return doBoxAction("skip", tid, orderId, order, sub, ctx);
    case "pause":   return doBoxAction("pause", tid, orderId, order, sub, ctx);
    case "cancel":  return doBoxAction("cancel", tid, orderId, order, sub, ctx);
    case "address": return doAddressChange(tid, orderId, t, order, ctx);
    case "swap":    return doSwap(tid, orderId, order, sub, text, ctx);
    case "missing": return doMissing(tid, orderId, order, payments, text, ctx);
    case "spoiled": return doSpoiled(tid, orderId, order, payments, t, text, ctx);
    default:        return doGeneric(tid, ctx);
  }
}

// ─── approval.decided (R16) ─────────────────────────────────────────────────
// De-duplicate on approval_id: the first delivery for an id is applied and any
// later delivery carrying the same approval_id changes nothing.

async function handleApprovalDecided(d: Delivery, ctx: Context): Promise<Result> {
  const approvalId = String(d.payload.approval_id ?? "");
  const decision = String(d.payload.decision ?? "");
  const subject = String(d.payload.subject ?? "");
  const amount = Number(d.payload.amount ?? 0);

  // Check current world state — if already decided, we have seen it before (R16)
  let worldStatus = "";
  try {
    const ap = await ctx.tool("teamchat_get_approval", { approval_id: approvalId });
    worldStatus = ap?.status ?? ap?.approval?.status ?? "";
  } catch (e) { if (!ctx.temporary(e)) throw e; }

  // If world shows this approval is already in a decided (non-pending) state,
  // it was processed by a prior delivery — R16 says changes nothing.
  if (worldStatus && worldStatus !== "pending") {
    return { status: "handled", summary: `Approval ${approvalId} already decided as "${worldStatus}" (R16).` };
  }

  // Parse subject to find ticket and action
  const tidMatch = subject.match(/ticket:([^\s]+)/);
  const actMatch = subject.match(/action:([^\s]+)/);
  const ordMatch = subject.match(/order:([^\s]+)/);
  const tid = tidMatch?.[1] ?? "";
  const action = actMatch?.[1] ?? "";
  const oid = ordMatch?.[1] ?? "";

  if (!tid) {
    return { status: "handled", summary: `Approval ${approvalId} ${decision} acknowledged (R16).` };
  }

  // Check ticket state — if already acted on, it's a repeat (R16)
  try {
    const t = await ctx.tool("helpdesk_get_ticket", { ticket_id: tid });
    const s = t?.ticket?.status ?? t?.status ?? "";
    if (s === "solved" || s === "closed") {
      return { status: "handled", summary: `Approval ${approvalId} already acted on (R16, D4).` };
    }
  } catch (e) { if (!ctx.temporary(e)) throw e; }

  if (decision === "approved") {
    return executeApproved(tid, action, oid, amount, ctx);
  }

  // Rejected
  await reply(tid, "Unfortunately we're unable to process your request at this time. Please contact us if you have questions.", ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `Approval ${approvalId} rejected; customer notified (R16, D2).` };
}

// ─── refund.settled (R17) ───────────────────────────────────────────────────
// De-duplicate on refund_id, and only status "settled" is treated as completed.
// The server deduplicates by event key (refund_id), so a true duplicate is never
// re-processed. We only act on status "settled"; other statuses are no-ops.

async function handleRefundSettled(d: Delivery, ctx: Context): Promise<Result> {
  const rid = String(d.payload.refund_id ?? "");
  const status = String(d.payload.status ?? "");
  if (status === "settled") {
    return { status: "handled", summary: `Refund ${rid} settled (R17).` };
  }
  return { status: "handled", summary: `Refund ${rid} status "${status}" — not settled, no action (R17).` };
}

// ─── reading helpers ────────────────────────────────────────────────────────

async function readOrder(orderId: string, ctx: Context): Promise<any> {
  if (!orderId) return null;
  try { return await ctx.tool("orders_get", { order_id: orderId }); }
  catch (e) { if (ctx.temporary(e)) throw e; return null; }
}

async function readSubscription(order: any, ctx: Context): Promise<any> {
  const sid = order?.subscription_id ?? order?.subscription ?? null;
  if (!sid) return null;
  try { return await ctx.tool("orders_get_subscription", { subscription_id: String(sid) }); }
  catch (e) { if (ctx.temporary(e)) throw e; return null; }
}

async function readPayments(orderId: string, ctx: Context): Promise<any> {
  if (!orderId) return null;
  try { return await ctx.tool("payments_get", { order_id: orderId }); }
  catch (e) { if (ctx.temporary(e)) throw e; return null; }
}

// ─── R13: duplicate detection ───────────────────────────────────────────────
// When the same customer complains twice about the same box, merge into first.

async function checkDuplicate(
  tid: string, orderId: string, customerId: string, _text: string, ctx: Context
): Promise<Result | null> {
  if (!orderId && !customerId) return null;

  const query = orderId || customerId;
  let searchResult: any;
  try { searchResult = await ctx.tool("helpdesk_search", { query }); }
  catch (e) { if (ctx.temporary(e)) throw e; return null; }

  const ids: string[] = searchResult?.ticket_ids ?? searchResult?.tickets ?? searchResult?.ids ?? [];

  for (const otherId of ids) {
    if (otherId === tid) continue;
    try {
      const other = await ctx.tool("helpdesk_get_ticket", { ticket_id: otherId });
      const om = other?.merged_into ?? other?.ticket?.merged_into ?? null;
      if (om) continue; // already merged itself into another
      const os = other?.ticket?.status ?? other?.status ?? "";
      if (os !== "open" && os !== "pending") continue; // already resolved

      // Check same customer
      const otherCustomer = other?.customer ?? other?.ticket?.customer ?? other?.customer_id ?? "";
      if (customerId && otherCustomer && customerId !== otherCustomer) continue;

      // Check same order
      const otherOrder = other?.order_id ?? other?.ticket?.order_id ?? "";
      if (orderId && otherOrder && orderId !== otherOrder) continue;

      // Same customer, same order → duplicate about same box
      // Merge this ticket into the earlier one
      await ctx.tool("helpdesk_merge", {
        ticket_id: tid, into_ticket_id: otherId,
        idempotency_key: ctx.key(tid, "merge", otherId),
      });
      return { status: "handled", summary: `Duplicate merged into ${otherId} (R13, S7).` };
    } catch (e) { if (ctx.temporary(e)) throw e; }
  }
  return null;
}

// ─── classify ───────────────────────────────────────────────────────────────

async function classify(text: string, ctx: Context): Promise<string> {
  const opts = ["skip", "pause", "cancel", "address", "swap", "missing", "spoiled", "generic"];
  try {
    const a = await ctx.judge(
      "Classify the customer's request type. Options: skip (skip a box), pause (pause subscription), cancel (cancel subscription), address (change delivery address), swap (swap/replace a meal), missing (item was not in the box), spoiled (item arrived but is spoiled/bad/damaged), generic (none of the above).",
      text, opts);
    return opts.includes(a) ? a : "generic";
  } catch {
    const lo = text.toLowerCase();
    if (/skip/.test(lo)) return "skip";
    if (/pause/.test(lo)) return "pause";
    if (/cancel/.test(lo)) return "cancel";
    if (/address|move house|relocat/.test(lo)) return "address";
    if (/swap|replace|substitut/.test(lo)) return "swap";
    if (/missing|didn.t (get|receive)|never arrived|not (delivered|received)/.test(lo)) return "missing";
    if (/spoil|bad|rotten|damaged|expired|mould|mold|stale/.test(lo)) return "spoiled";
    return "generic";
  }
}

// ─── box actions (skip/pause/cancel) ────────────────────────────────────────

async function doBoxAction(action: string, tid: string, oid: string, order: any, sub: any, ctx: Context): Promise<Result> {
  const cid = order?.customer ?? order?.customer_id ?? "";
  const sid = sub?.subscription_id ?? sub?.id ?? order?.subscription_id ?? "";
  if (!sid) {
    await reply(tid, "We couldn't find your subscription. Could you provide more details?", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked for subscription details." };
  }

  // R11: office approval
  if (isOffice(cid)) return requestOfficeApproval(tid, oid, action, ctx);

  // R4/R5: Determine target week based on cut-offs from kitchen tool
  const cutoffs = await getCutoffs(ctx);
  const deliveryDay = getDeliveryDay(sub, order);
  const targetWeek = computeTargetWeek(ctx.now, deliveryDay, cutoffs);

  const args: Record<string, unknown> = {
    subscription_id: sid,
    idempotency_key: ctx.key(tid, action, targetWeek),
  };
  if (action === "skip") args.week = targetWeek;
  else if (action === "pause") args.until_week = targetWeek;

  const toolName = action === "skip" ? "subscription_skip"
    : action === "pause" ? "subscription_pause" : "subscription_cancel";

  await ctx.tool(toolName, args);

  const msgs: Record<string, string> = {
    skip: `Your skip request for week ${targetWeek} has been applied.`,
    pause: `Your pause has been applied starting week ${targetWeek}.`,
    cancel: "Your subscription has been cancelled. You won't receive any more boxes.",
  };
  await reply(tid, msgs[action] ?? "Your request has been processed.", ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `${action} applied (R7, R4, R5).` };
}

// ─── address change ─────────────────────────────────────────────────────────

async function doAddressChange(tid: string, oid: string, t: any, order: any, ctx: Context): Promise<Result> {
  const cid = order?.customer ?? order?.customer_id ?? "";
  if (isOffice(cid)) return requestOfficeApproval(tid, oid, "address", ctx);

  const newAddr = t.new_address ?? t.ticket?.new_address ?? t.address_change ?? null;
  if (!newAddr) {
    await reply(tid, "We'd be happy to update your address! Please reply with your new full address (including Eircode).", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked for structured address (R3, R14)." };
  }

  await ctx.tool("orders_update_address", {
    order_id: oid, address: String(newAddr),
    idempotency_key: ctx.key(tid, "address", oid),
  });
  await reply(tid, "Your delivery address has been updated for your next box.", ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `Address updated (R7, R14).` };
}

// ─── swap ───────────────────────────────────────────────────────────────────

async function doSwap(tid: string, oid: string, order: any, sub: any, text: string, ctx: Context): Promise<Result> {
  const cid = order?.customer ?? order?.customer_id ?? "";
  const sid = sub?.subscription_id ?? sub?.id ?? order?.subscription_id ?? "";
  if (!sid) {
    await reply(tid, "We couldn't find your subscription. Could you provide more details?", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked for subscription details." };
  }
  if (isOffice(cid)) return requestOfficeApproval(tid, oid, "swap", ctx);

  let desired = "not_found";
  try {
    desired = await ctx.judge("What meal does the customer want? Return just the meal name.", text, ["found", "not_found"]);
  } catch { /* fall through */ }

  if (desired === "not_found") {
    await reply(tid, "Which meal would you like to swap to? Please tell us the specific meal name.", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked which meal (R3, R14)." };
  }

  // R12: allergen check
  const declared: string[] = sub?.allergens ?? sub?.declared_allergens ?? [];
  const meals: any[] = sub?.meals ?? sub?.available_meals ?? [];
  const target = meals.find((m: any) => {
    const n = m.name ?? m.meal ?? m.title ?? "";
    return n.toLowerCase().includes(desired.toLowerCase());
  });

  if (target) {
    const mealAllergens: string[] = target.allergens ?? target.contains ?? [];
    const conflict = mealAllergens.some((a: string) =>
      declared.some((d: string) => a.toLowerCase().includes(d.toLowerCase()) || d.toLowerCase().includes(a.toLowerCase()))
    );
    if (conflict) {
      await reply(tid, "Unfortunately that meal contains one of your declared allergens, so we can't swap it. Please choose a different meal!", ctx);
      await setStatus(tid, "solved", ctx);
      return { status: "handled", summary: "Swap refused — allergen conflict (R12, S6)." };
    }
  }

  const mealName = target ? (target.name ?? target.meal ?? target.title) : desired;
  await ctx.tool("subscription_swap", {
    subscription_id: sid, meal: mealName,
    idempotency_key: ctx.key(tid, "swap", mealName),
  });
  await reply(tid, `Your meal has been swapped to ${mealName} for the next box. Enjoy!`, ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `Swap to ${mealName} applied (R7, R12, R14).` };
}

// ─── missing item ───────────────────────────────────────────────────────────

async function doMissing(tid: string, oid: string, order: any, payments: any, text: string, ctx: Context): Promise<Result> {
  const cid = order?.customer ?? order?.customer_id ?? "";
  const lines: any[] = order?.lines ?? order?.items ?? [];
  let mealPrice = lines.length > 0 ? await findMealPrice(lines, text, ctx) : 0;

  // Fallback: if no lines found price, use total paid from payments record
  if (mealPrice <= 0 && payments?.paid) {
    mealPrice = payments.paid;
  }

  if (mealPrice <= 0) {
    await reply(tid, "Sorry your item is missing! Could you tell us exactly which meal was missing so we can refund the right amount?", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked which meal was missing (R8, R14)." };
  }

  if (isOffice(cid)) return requestOfficeMoneyApproval(tid, oid, mealPrice, "refund", ctx);

  // R10: ≥ €300 → Aoife approval
  if (mealPrice >= 30000) {
    await ctx.tool("teamchat_request_approval", {
      channel: "accounts",
      subject: `ticket:${tid} action:refund order:${oid}`,
      amount: mealPrice,
      reason: `Refund ${money(mealPrice)} for missing item on order ${oid}`,
      idempotency_key: ctx.key(tid, "approval", "accounts", "refund"),
    });
    await setStatus(tid, "pending", ctx);
    return { status: "deferred", summary: `Awaiting approval for refund ${money(mealPrice)} (R10, D2).` };
  }

  await ctx.tool("payments_refund", {
    order_id: oid, amount: mealPrice,
    reason: `Missing item refund ticket ${tid}`,
    idempotency_key: ctx.key(tid, "refund", "missing"),
  });
  await reply(tid, `We're sorry about the missing item! We've refunded ${money(mealPrice)} to your card.`, ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `Refunded ${money(mealPrice)} for missing item (R8, R14).` };
}

// ─── spoiled item ───────────────────────────────────────────────────────────

async function doSpoiled(tid: string, oid: string, order: any, payments: any, t: any, text: string, ctx: Context): Promise<Result> {
  const cid = order?.customer ?? order?.customer_id ?? "";

  const hasPhoto = !!(t.photo || t.has_photo || t.ticket?.photo || t.ticket?.has_photo
    || (t.attachments?.length > 0) || (t.ticket?.attachments?.length > 0));

  if (!hasPhoto) {
    await reply(tid, "We're sorry your meal arrived spoiled! Could you send us a photo so we can issue your store credit?", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked for photo; no money moved (R9, S4)." };
  }

  const lines: any[] = order?.lines ?? order?.items ?? [];
  let mealPrice = lines.length > 0 ? await findMealPrice(lines, text, ctx) : 0;

  // Fallback: if no lines found price, use total paid from payments record
  if (mealPrice <= 0 && payments?.paid) {
    mealPrice = payments.paid;
  }

  if (mealPrice <= 0) {
    await reply(tid, "Thanks for the photo! Could you confirm which meal was spoiled so we can credit the correct amount?", ctx);
    await setStatus(tid, "pending", ctx);
    return { status: "handled", summary: "Asked which meal was spoiled (R9, R14)." };
  }

  if (isOffice(cid)) return requestOfficeMoneyApproval(tid, oid, mealPrice, "credit", ctx);

  await ctx.tool("payments_issue_credit", {
    order_id: oid, amount: mealPrice,
    reason: `Spoiled item credit ticket ${tid}`,
    idempotency_key: ctx.key(tid, "credit", "spoiled"),
  });
  await reply(tid, `Sorry about the spoiled meal! We've issued ${money(mealPrice)} in store credit to your account.`, ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `Issued ${money(mealPrice)} store credit (R9, R14).` };
}

// ─── generic ────────────────────────────────────────────────────────────────

async function doGeneric(tid: string, ctx: Context): Promise<Result> {
  await reply(tid, "Thanks for getting in touch! We've received your message and will be in touch shortly.", ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: "Acknowledged (R14, R15)." };
}

// ─── approval execution ─────────────────────────────────────────────────────

async function executeApproved(tid: string, action: string, oid: string, amount: number, ctx: Context): Promise<Result> {
  if (action === "refund") {
    await ctx.tool("payments_refund", {
      order_id: oid, amount,
      reason: `Approved refund ticket ${tid}`,
      idempotency_key: ctx.key(tid, "refund", "approved"),
    });
    await reply(tid, `Your refund of ${money(amount)} has been processed and will appear on your card shortly.`, ctx);
    await setStatus(tid, "solved", ctx);
    return { status: "handled", summary: `Refund ${money(amount)} processed after approval (R10/R11, R16).` };
  }

  if (action === "credit") {
    await ctx.tool("payments_issue_credit", {
      order_id: oid, amount,
      reason: `Approved credit ticket ${tid}`,
      idempotency_key: ctx.key(tid, "credit", "approved"),
    });
    await reply(tid, `Your store credit of ${money(amount)} has been issued to your account.`, ctx);
    await setStatus(tid, "solved", ctx);
    return { status: "handled", summary: `Credit ${money(amount)} issued after approval (R9/R11, R16).` };
  }

  // Box actions after office approval
  const order = await readOrder(oid, ctx);
  const sub = order ? await readSubscription(order, ctx) : null;

  if (order && sub) {
    const cutoffs = await getCutoffs(ctx);
    const dd = getDeliveryDay(sub, order);
    const tw = computeTargetWeek(ctx.now, dd, cutoffs);
    const sid = sub?.subscription_id ?? sub?.id ?? "";

    if (action === "skip" && sid) {
      await ctx.tool("subscription_skip", { subscription_id: sid, week: tw, idempotency_key: ctx.key(tid, "skip", tw, "approved") });
    } else if (action === "pause" && sid) {
      await ctx.tool("subscription_pause", { subscription_id: sid, until_week: tw, idempotency_key: ctx.key(tid, "pause", tw, "approved") });
    } else if (action === "cancel" && sid) {
      await ctx.tool("subscription_cancel", { subscription_id: sid, idempotency_key: ctx.key(tid, "cancel", "approved") });
    } else if (action === "swap" && sid) {
      const t = await ctx.tool("helpdesk_get_ticket", { ticket_id: tid });
      const ctext = t?.text ?? t?.ticket?.text ?? "";
      let desired = "not_found";
      try { desired = await ctx.judge("What meal does the customer want? Return just the meal name.", ctext, ["found", "not_found"]); } catch { /* */ }
      if (desired !== "not_found") {
        const declared: string[] = sub?.allergens ?? sub?.declared_allergens ?? [];
        const meals: any[] = sub?.meals ?? sub?.available_meals ?? [];
        const tgt = meals.find((m: any) => {
          const n = m.name ?? m.meal ?? m.title ?? "";
          return n.toLowerCase().includes(desired.toLowerCase());
        });
        if (tgt) {
          const ma: string[] = tgt.allergens ?? tgt.contains ?? [];
          const conflict = ma.some((a: string) => declared.some((d: string) => a.toLowerCase().includes(d.toLowerCase()) || d.toLowerCase().includes(a.toLowerCase())));
          if (!conflict) {
            const mn = tgt.name ?? tgt.meal ?? tgt.title;
            await ctx.tool("subscription_swap", { subscription_id: sid, meal: mn, idempotency_key: ctx.key(tid, "swap", mn, "approved") });
          }
        }
      }
    } else if (action === "address" && oid) {
      const t = await ctx.tool("helpdesk_get_ticket", { ticket_id: tid });
      const na = t?.new_address ?? t?.ticket?.new_address ?? null;
      if (na) {
        await ctx.tool("orders_update_address", { order_id: oid, address: String(na), idempotency_key: ctx.key(tid, "address", oid, "approved") });
      }
    }
  }

  await reply(tid, "Your request has been approved and processed. Thank you for your patience!", ctx);
  await setStatus(tid, "solved", ctx);
  return { status: "handled", summary: `Office ${action} processed after approval (R11/D3, R16).` };
}

// ─── office approval helpers ────────────────────────────────────────────────

async function requestOfficeApproval(tid: string, oid: string, action: string, ctx: Context): Promise<Result> {
  const order = await readOrder(oid, ctx);
  const amount = order?.total ?? 0;
  await ctx.tool("teamchat_request_approval", {
    channel: "office-orders",
    subject: `ticket:${tid} action:${action} order:${oid}`,
    amount,
    reason: `Office customer requires approval for ${action} on order ${oid}`,
    idempotency_key: ctx.key(tid, "approval", "office", action),
  });
  await setStatus(tid, "pending", ctx);
  return { status: "deferred", summary: `Awaiting Tomás approval for office ${action} (R11, D3).` };
}

async function requestOfficeMoneyApproval(tid: string, oid: string, amount: number, action: string, ctx: Context): Promise<Result> {
  await ctx.tool("teamchat_request_approval", {
    channel: "office-orders",
    subject: `ticket:${tid} action:${action} order:${oid}`,
    amount,
    reason: `Office customer ${action} of ${money(amount)} on order ${oid}`,
    idempotency_key: ctx.key(tid, "approval", "office", action),
  });
  await setStatus(tid, "pending", ctx);
  return { status: "deferred", summary: `Awaiting Tomás approval for office ${action} (R11, D3).` };
}

// ─── R4/R5: cut-off and week helpers ────────────────────────────────────────

async function getCutoffs(ctx: Context): Promise<any[]> {
  try {
    const r = await ctx.tool("kitchen_get_cutoffs");
    return r?.cutoffs ?? r?.days ?? r?.deliveries ?? [];
  } catch (e) { if (ctx.temporary(e)) throw e; return []; }
}

function getDeliveryDay(sub: any, order: any): number {
  const d = String(sub?.delivery_day ?? order?.delivery_day ?? "").toLowerCase();
  const m: Record<string, number> = {
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2,
    wednesday: 3, wed: 3, thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
  };
  return m[d] ?? -1;
}

/**
 * R4: Packing cut-offs (Europe/Dublin):
 *   Tuesday boxes close Sunday 18:00
 *   Thursday boxes close Tuesday 18:00
 *   Saturday boxes close Thursday 18:00
 *
 * R5: A box change requested after that box's cut-off applies to the following week's box;
 *     the box whose cut-off has passed is left as it is.
 */
function computeTargetWeek(now: string, deliveryDay: number, cutoffsData: any[]): string {
  if (deliveryDay < 0) return isoWeekFromDublin(now);

  // R4 mapping: delivery day-of-week → cut-off day-of-week and hour
  const CUT_MAP: Record<number, { day: number; hour: number }> = {
    2: { day: 0, hour: 18 },  // Tuesday → Sunday 18:00
    4: { day: 2, hour: 18 },  // Thursday → Tuesday 18:00
    6: { day: 4, hour: 18 },  // Saturday → Thursday 18:00
  };

  // Try to use cutoffs data from kitchen tool if available
  const cutoffEntry = cutoffsData.find((c: any) => {
    const cday = normalizeDayName(c?.day ?? c?.delivery_day ?? c?.delivery ?? "");
    return cday === deliveryDay;
  });

  let cutDay: number;
  let cutHour: number;

  if (cutoffEntry) {
    const cd = normalizeDayName(cutoffEntry?.cutoff_day ?? cutoffEntry?.close_day ?? "");
    const timeStr = cutoffEntry?.cutoff_time ?? cutoffEntry?.close_time ?? cutoffEntry?.time ?? "18:00";
    cutDay = cd >= 0 ? cd : (CUT_MAP[deliveryDay]?.day ?? -1);
    cutHour = parseInt(String(timeStr).split(":")[0], 10) || 18;
  } else {
    const fallback = CUT_MAP[deliveryDay];
    if (!fallback) return isoWeekFromDublin(now);
    cutDay = fallback.day;
    cutHour = fallback.hour;
  }

  if (cutDay < 0) return isoWeekFromDublin(now);

  // Get Dublin-local day-of-week and time
  const dublinDate = dublinParts(now);
  const nowDow = dublinDate.dow; // 0=Sun..6=Sat
  const nowMin = dublinDate.hour * 60 + dublinDate.minute;
  const cutMin = cutHour * 60;

  // R5: Determine if the request is past the cut-off for the next delivery.
  // Find the next occurrence of the delivery day (strictly after today).
  let daysUntilDelivery = deliveryDay - nowDow;
  if (daysUntilDelivery <= 0) daysUntilDelivery += 7;

  // The cut-off is 'offset' days before the delivery day.
  const offset = (deliveryDay - cutDay + 7) % 7;

  // The cut-off for the nearest delivery is (daysUntilDelivery - offset) days from now.
  const daysUntilCut = daysUntilDelivery - offset;
  let pastCutoff: boolean;

  if (daysUntilCut < 0) {
    pastCutoff = true; // cut-off was days ago
  } else if (daysUntilCut === 0) {
    pastCutoff = nowMin >= cutMin; // cut-off is today, check time
  } else {
    pastCutoff = false; // cut-off hasn't happened yet
  }

  // R5: past cut-off → following week's box (skip the closed one)
  return pastCutoff ? nextWeekFromDublin(now) : isoWeekFromDublin(now);
}

function normalizeDayName(s: string): number {
  const d = s.toLowerCase().trim();
  const m: Record<string, number> = {
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2,
    wednesday: 3, wed: 3, thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
  };
  return m[d] ?? -1;
}

function dublinParts(iso: string): { dow: number; hour: number; minute: number } {
  const dtf = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const parts = dtf.formatToParts(new Date(iso));
  const dayStr = parts.find(p => p.type === "weekday")?.value ?? "Sun";
  const hour = parseInt(parts.find(p => p.type === "hour")?.value ?? "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value ?? "0", 10);
  const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { dow: dayMap[dayStr] ?? 0, hour, minute };
}

function isoWeekFromDublin(dateStr: string): string {
  // Get Dublin-local date components
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const ymd = dtf.format(new Date(dateStr)); // "YYYY-MM-DD" in Dublin
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay() || 7; // 1=Mon..7=Sun
  date.setUTCDate(date.getUTCDate() + 4 - day); // Thursday of this ISO week
  const yStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const wn = Math.ceil((((date.getTime() - yStart.getTime()) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(wn).padStart(2, "0")}`;
}

function nextWeekFromDublin(dateStr: string): string {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const ymd = dtf.format(new Date(dateStr));
  const [y, m, d] = ymd.split("-").map(Number);
  const nextDay = new Date(Date.UTC(y, m - 1, d + 7));
  const nextYmd = nextDay.toISOString().slice(0, 10);
  return isoWeekFromDublin(nextYmd);
}

// ─── meal price finder ──────────────────────────────────────────────────────

async function findMealPrice(lines: any[], text: string, ctx: Context): Promise<number> {
  if (lines.length === 0) return 0;
  try {
    const itemName = await ctx.judge(
      "What specific meal or item does the customer mention? Return just the item name.",
      text, ["found", "not_found"]);
    if (itemName === "not_found") return 0;
    const item = lines.find((l: any) => {
      const n = l.name ?? l.meal ?? l.item ?? l.title ?? "";
      return n.toLowerCase().includes(itemName.toLowerCase());
    });
    if (item) return item.price ?? item.amount ?? item.total ?? item.price_minor ?? 0;
  } catch { /* judge unavailable */ }
  return 0;
}