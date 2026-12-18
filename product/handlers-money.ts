import type { Context } from "../types.ts";
import { replyToTicket, setStatus, isOfficeCustomer, needsAoifeApproval, hasPhoto, formatMoney } from "./helpers.ts";

/** Handle missing item complaint (R8: refund to card) */
export async function handleMissingItem(
  ticket: any, ticketId: string, order: any, payments: any, ctx: Context
): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const orderId = order.order_id ?? order.id ?? "";

  // R21: Read payment info to get meal price
  const paidAmount = payments?.paid ?? payments?.total_paid ?? payments?.amount ?? 0;
  const remaining = payments?.remaining ?? payments?.refundable ?? 0;

  // Determine the amount to refund - use payments record, not ticket text (D6, R3)
  // For missing items, we need to know the meal price from the order lines
  const lines: any[] = order.lines ?? order.items ?? [];
  let mealPrice = 0;

  // Try to find the specific missing item's price from the order
  if (lines.length > 0) {
    // Use judge to identify which item is missing
    const customerText = ticket.text ?? ticket.ticket?.text ?? "";
    try {
      const itemName = await ctx.judge(
        "What specific meal or item does the customer say is missing? Return just the item name.",
        customerText,
        ["found", "not_found"]
      );
      if (itemName !== "not_found") {
        const item = lines.find((l: any) => {
          const name = l.name ?? l.meal ?? l.item ?? l.title ?? "";
          return name.toLowerCase().includes(itemName.toLowerCase());
        });
        if (item) mealPrice = item.price ?? item.amount ?? item.total ?? 0;
      }
    } catch { /* judge not available */ }
  }

  // If we couldn't identify a specific item, we can't determine the exact refund amount
  // Ask the customer or use a reasonable default
  if (mealPrice === 0 && remaining > 0) {
    // Can't determine exact price - ask for more detail
    await replyToTicket(ticketId,
      "Sorry to hear your item is missing! Could you tell us exactly which meal was missing so we can process the correct refund amount?",
      ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer which meal was missing for refund (R8, R14)." };
  }

  // R10: Check if refund >= €300 needs Aoife's approval
  if (needsAoifeApproval(mealPrice)) {
    await ctx.tool("teamchat_request_approval", {
      channel: "accounts",
      subject: `ticket:${ticketId} refund missing item order:${orderId}`,
      amount: mealPrice,
      reason: `Refund of ${formatMoney(mealPrice)} for missing item on order ${orderId}`,
      idempotency_key: ctx.key(ticketId, "approval", "accounts", "refund"),
    });
    await setStatus(ticketId, "pending", ctx);
    return { status: "deferred", summary: `Awaiting Aoife's approval for refund ≥ €300.00 (R10, D2).` };
  }

  // R11: Office customer check
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeMoneyApproval(ticketId, orderId, mealPrice, "refund", ctx);
  }

  // Issue the refund
  await ctx.tool("payments_refund", {
    order_id: orderId,
    amount: mealPrice,
    reason: `Missing item refund for ticket ${ticketId}`,
    idempotency_key: ctx.key(ticketId, "refund", "missing"),
  });

  await replyToTicket(ticketId,
    `We're sorry about the missing item! We've refunded ${formatMoney(mealPrice)} to your card. It should appear within a few business days.`,
    ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: `Refunded ${formatMoney(mealPrice)} to card for missing item (R8, R14).` };
}

/** Handle spoiled item complaint (R9: store credit, only with photo) */
export async function handleSpoiledItem(
  ticket: any, ticketId: string, order: any, payments: any, ctx: Context
): Promise<{ status: string; summary: string }> {
  const customerId = order.customer ?? order.customer_id ?? "";
  const orderId = order.order_id ?? order.id ?? "";

  // R9: Spoiled item needs a photo - check for one
  const ticketHasPhoto = hasPhoto(ticket);

  if (!ticketHasPhoto) {
    // Ask for photo, move no money (R9)
    await replyToTicket(ticketId,
      "We're so sorry your meal arrived spoiled! Could you please send us a photo of the item so we can process your store credit? Once we have the photo, we'll sort this right away.",
      ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer for photo of spoiled item; no money moved (R9, S4)." };
  }

  // Determine the meal price from order
  const lines: any[] = order.lines ?? order.items ?? [];
  let mealPrice = 0;
  const customerText = ticket.text ?? ticket.ticket?.text ?? "";

  try {
    const itemName = await ctx.judge(
      "What specific meal or item does the customer say was spoiled? Return just the item name.",
      customerText,
      ["found", "not_found"]
    );
    if (itemName !== "not_found") {
      const item = lines.find((l: any) => {
        const name = l.name ?? l.meal ?? l.item ?? l.title ?? "";
        return name.toLowerCase().includes(itemName.toLowerCase());
      });
      if (item) mealPrice = item.price ?? item.amount ?? item.total ?? 0;
    }
  } catch { /* judge not available */ }

  if (mealPrice === 0) {
    await replyToTicket(ticketId,
      "Thanks for the photo! We'd like to issue you store credit for the spoiled item. Could you confirm which meal was spoiled so we can credit the correct amount?",
      ctx);
    await setStatus(ticketId, "pending", ctx);
    return { status: "handled", summary: "Asked customer which meal was spoiled (R9, R14)." };
  }

  // R11: Office customer check
  if (isOfficeCustomer(customerId)) {
    return await requestOfficeMoneyApproval(ticketId, orderId, mealPrice, "credit", ctx);
  }

  // Issue store credit
  await ctx.tool("payments_issue_credit", {
    order_id: orderId,
    amount: mealPrice,
    reason: `Spoiled item store credit for ticket ${ticketId}`,
    idempotency_key: ctx.key(ticketId, "credit", "spoiled"),
  });

  await replyToTicket(ticketId,
    `We're sorry about the spoiled meal! We've issued ${formatMoney(mealPrice)} in store credit to your account. You can use it on your next order.`,
    ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: `Issued ${formatMoney(mealPrice)} store credit for spoiled item with photo (R9, R14).` };
}

/** Handle a generic ticket (no specific type identified) */
export async function handleGenericTicket(ticket: any, ticketId: string, ctx: Context): Promise<{ status: string; summary: string }> {
  await replyToTicket(ticketId,
    "Thanks for getting in touch! We've received your message and will get back to you shortly.",
    ctx);
  await setStatus(ticketId, "solved", ctx);
  return { status: "handled", summary: "Acknowledged generic ticket (R14, R15)." };
}

/** Request office approval for money movement (R11) */
async function requestOfficeMoneyApproval(
  ticketId: string, orderId: string, amount: number, action: string, ctx: Context
): Promise<{ status: string; summary: string }> {
  await ctx.tool("teamchat_request_approval", {
    channel: "office-orders",
    subject: `ticket:${ticketId} ${action} order:${orderId}`,
    amount,
    reason: `Office customer requires approval for ${action} of ${formatMoney(amount)} on order ${orderId}`,
    idempotency_key: ctx.key(ticketId, "approval", "office", action),
  });
  await setStatus(ticketId, "pending", ctx);
  return { status: "deferred", summary: `Awaiting Tomás's approval for office ${action} (R11, D3).` };
}