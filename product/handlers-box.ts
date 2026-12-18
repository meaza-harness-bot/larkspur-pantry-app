import type { Context } from "../types.ts";
import { replyToTicket, setStatus, isOfficeCustomer, getIsoWeek, getNextIsoWeek, isMealSafe } from "./helpers.ts";

const TZ = "Europe/Dublin";

// Cut-offs: Tue boxes -> Sun 18:00; Thu boxes -> Tue 18:00; Sat boxes -> Thu 18:00
// Day numbers: Sun=0, Mon=1, Tue=2, Wed=3, Thu=4, Fri=5, Sat=6
const CUTOFF_MAP: Record<number, { day: number; hour: number; min: number }> = {
  2: { day: 0, hour: 18, min: 0 }, // Tuesday box -> Sunday 18:00
  4: { day: 2, hour: 18, min: 0 }, // Thursday box -> Tuesday 18:00
  6: { day: 4, hour: 18, min: 0 }, // Saturday box -> Thursday 18:00
};

/** Determine which delivery day the subscription uses */
function getDeliveryDay(subscription: any, order: any): number {
  const dayStr = subscription?.delivery_day ?? order?.delivery_day ?? "";
  const dayMap: Record<string, number> = {
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2,
    wednesday: 3, wed: 3, thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
  };
  return dayMap[String(dayStr).toLowerCase()] ?? -1;
}

/** Determine which week the change should apply to based on cut-off rules (R4, R5) */
function getTargetWeek(now: string, deliveryDay: number): string {
  // Get current day of week and time in Dublin timezone
  const dateStr = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  const timeStr = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(now));
  // Get day of week (0=Sun, 1=Mon, ..., 6=Sat)
  const dayOfWeek = new Date(dateStr + "T12:00:00Z").getUTCDay();
  const [currentHour, currentMin] = timeStr.split(":").map(Number);
  const currentMinutes = currentHour * 60 + currentMin;

  const cutoff = CUTOFF_MAP[deliveryDay];
  if (!cutoff) return getIsoWeek(now); // Can't determine cut-off, use current week

  const cutoffMinutes = cutoff.hour * 60 + cutoff.min;

  // The cutoff day is always BEFORE the delivery day in the weekly cycle.
  // Example: Tue delivery (day 2) has cutoff Sun (day 0).
  //          Thu delivery (day 4) has cutoff Tue (day 2).
  //          Sat delivery (day 6) has cutoff Thu (day 4).
  //
  // We need to determine if the cutoff for THIS week's box has passed.
  // The cutoff moment is: cutoff.day at cutoffMinutes.
  // Calculate minutes from now to the cutoff (going forward in the week).

  // How many days until the cutoff day (0 if today, positive if future, negative if already passed)
  let daysUntilCutoffDay = cutoff.day - dayOfWeek;

  // If cutoff day is in the past this week (e.g., it's Wednesday and cutoff was Sunday),
  // the cutoff has passed for this week's box.
  // If cutoff day is today, check the time.
  // If cutoff day is in the future, we're in time.

  let pastCutoff: boolean;

  if (daysUntilCutoffDay < 0) {
    // Cutoff day already passed this week - it's late
    pastCutoff = true;
  } else if (daysUntilCutoffDay === 0) {
    // Cutoff day is today - check if we've passed the time
    pastCutoff = currentMinutes >= cutoffMinutes;
  } else {
    // Cutoff day is still ahead this week - we're in time
    pastCutoff = false;
  }

  if (pastCutoff) {
    // R5: applies to the following week's box
    return getNextIsoWeek(now);
  }
  return getIsoWeek(now);
}

/** Handle skip request (R7: subscription_skip) */
export async function handleSkip(ticket: any, ticketId: string, order: any, subscription: any, ctx: Context): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const subId = subscription?.subscription_id ?? subscription?.id ?? order.subscription_id ?? "";

  if (!subId) {
    await replyToTicket(ticketId, "We couldn't find your subscription. Could you provide more details?", ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer for subscription details (R15)." };
  }

  // R11: office customers need Tomás's approval first
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeApproval(ticketId, order, "skip", ctx);
  }

  // R4/R5: Determine target week based on cut-off
  const deliveryDay = getDeliveryDay(subscription, order);
  const targetWeek = getTargetWeek(ctx.now, deliveryDay);

  // Apply the skip
  await ctx.tool("subscription_skip", {
    subscription_id: subId,
    week: targetWeek,
    idempotency_key: ctx.key(ticketId, "skip", targetWeek),
  });

  await replyToTicket(ticketId, `Your skip request for the box in week ${targetWeek} has been applied. We'll make sure the kitchen knows not to pack that box.`, ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: `Skip applied for week ${targetWeek} (R4, R5, R7, R14).` };
}

/** Handle pause request (R7: subscription_pause) */
export async function handlePause(ticket: any, ticketId: string, order: any, subscription: any, ctx: Context): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const subId = subscription?.subscription_id ?? subscription?.id ?? order.subscription_id ?? "";

  if (!subId) {
    await replyToTicket(ticketId, "We couldn't find your subscription. Could you provide more details?", ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer for subscription details (R15)." };
  }

  // R11: office customers need Tomás's approval first
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeApproval(ticketId, order, "pause", ctx);
  }

  const deliveryDay = getDeliveryDay(subscription, order);
  const targetWeek = getTargetWeek(ctx.now, deliveryDay);

  await ctx.tool("subscription_pause", {
    subscription_id: subId,
    until_week: targetWeek,
    idempotency_key: ctx.key(ticketId, "pause", targetWeek),
  });

  await replyToTicket(ticketId, `Your pause request has been applied starting with the box in week ${targetWeek}. Your subscription will resume after that.`, ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: `Pause applied until week ${targetWeek} (R4, R5, R7, R14).` };
}

/** Handle cancel request (R7: subscription_cancel) */
export async function handleCancel(ticket: any, ticketId: string, order: any, subscription: any, ctx: Context): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const subId = subscription?.subscription_id ?? subscription?.id ?? order.subscription_id ?? "";

  if (!subId) {
    await replyToTicket(ticketId, "We couldn't find your subscription. Could you provide more details?", ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer for subscription details (R15)." };
  }

  // R11: office customers need Tomás's approval first
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeApproval(ticketId, order, "cancel", ctx);
  }

  await ctx.tool("subscription_cancel", {
    subscription_id: subId,
    idempotency_key: ctx.key(ticketId, "cancel"),
  });

  await replyToTicket(ticketId, "Your subscription has been cancelled. You won't receive any more boxes. If you change your mind, you can always start again!", ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: "Subscription cancelled (R7, R14)." };
}

/** Handle address change (R7: orders_update_address) */
export async function handleAddressChange(ticket: any, ticketId: string, order: any, ctx: Context): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const orderId = order.order_id ?? order.id ?? "";

  // R11: office customers need approval
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeApproval(ticketId, order, "address", ctx);
  }

  // R3: cannot take address from ticket text alone. Check for structured address field on ticket/order.
  // The ticket might have a structured new_address or address_change field.
  const newAddress = ticket.new_address ?? ticket.ticket?.new_address ?? ticket.address_change ?? null;

  if (!newAddress) {
    // No structured address available - ask the customer to provide it through a proper channel
    await replyToTicket(ticketId,
      "We'd be happy to help update your delivery address! Could you please provide your new full address (including Eircode) by replying to this ticket or updating it in your account settings?",
      ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer for structured new address; cannot use ticket text alone (R3)." };
  }

  // Check cut-off timing (R4, R5)
  const subscription = order.subscription_id ? await ctx.tool("orders_get_subscription", { subscription_id: String(order.subscription_id) }) : null;
  const deliveryDay = getDeliveryDay(subscription, order);
  const targetWeek = getTargetWeek(ctx.now, deliveryDay);

  // Apply the address change
  await ctx.tool("orders_update_address", {
    order_id: orderId,
    address: String(newAddress),
    idempotency_key: ctx.key(ticketId, "address", orderId),
  });

  await replyToTicket(ticketId,
    "Your delivery address has been updated! The change will apply to your next box.",
    ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: `Address updated for order ${orderId} (R7, R14).` };
}

/** Handle meal swap */
export async function handleSwap(ticket: any, ticketId: string, order: any, subscription: any, ctx: Context): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const subId = subscription?.subscription_id ?? subscription?.id ?? order.subscription_id ?? "";
  const customerText = ticket.text ?? ticket.ticket?.text ?? "";

  if (!subId) {
    await replyToTicket(ticketId, "We couldn't find your subscription. Could you provide more details?", ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer for subscription details (R15)." };
  }

  // R11: office customers need approval
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeApproval(ticketId, order, "swap", ctx);
  }

  // Determine what meal to swap to using judge
  let desiredMeal: string;
  try {
    desiredMeal = await ctx.judge(
      "What meal does the customer want to swap to? Return just the meal name.",
      customerText,
      ["found", "not_found"]
    );
  } catch {
    desiredMeal = "not_found";
  }

  if (desiredMeal === "not_found") {
    await replyToTicket(ticketId, "Which meal would you like to swap to? Please let us know the specific meal name from our menu.", ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer which meal to swap to (R3)." };
  }

  // R12: Check allergens
  const declaredAllergens: string[] = subscription?.allergens ?? subscription?.declared_allergens ?? [];
  const meals: any[] = subscription?.meals ?? [];

  // Find the desired meal in the available meals
  const targetMeal = meals.find((m: any) => {
    const name = m.name ?? m.meal ?? m.title ?? "";
    return name.toLowerCase().includes(desiredMeal.toLowerCase());
  });

  if (targetMeal && !isMealSafe(targetMeal, declaredAllergens)) {
    await replyToTicket(ticketId, "Unfortunately, that meal contains one or more of your declared allergens, so we can't swap it for you. Please choose a different meal from our menu!", ctx);
    await setStatus(ticketId, "solved", ctx);
    return { status: "handled", summary: "Swap refused due to allergen conflict (R12, R14)." };
  }

  // Apply the swap
  await ctx.tool("subscription_swap", {
    subscription_id: subId,
    meal: targetMeal ? (targetMeal.name ?? targetMeal.meal ?? targetMeal.title) : desiredMeal,
    idempotency_key: ctx.key(ticketId, "swap", desiredMeal),
  });

  await replyToTicket(ticketId, `Your meal has been swapped to ${desiredMeal} for the next box. Enjoy!`, ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: `Meal swap applied to ${desiredMeal} (R12, R7, R14).` };
}

/** Request office approval from Tomás (R11) */
async function requestOfficeApproval(ticketId: string, order: any, action: string, ctx: Context): Promise<{ status: string; summary: string }> {
  const orderId = order.order_id ?? order.id ?? "";
  const amount = order.total ?? 0;

  await ctx.tool("teamchat_request_approval", {
    channel: "office-orders",
    subject: `ticket:${ticketId} action:${action} order:${orderId}`,
    amount: amount,
    reason: `Office customer requires approval for ${action} on order ${orderId}`,
    idempotency_key: ctx.key(ticketId, "approval", "office", action),
  });

  await setStatus(ticketId, "pending", ctx);
  return { status: "deferred", summary: `Awaiting Tomás's approval for office order ${action} (R11, D3).` };
}