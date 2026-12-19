// Ticket flow: read the world, detect duplicates (R6), gate office orders on approval (R5),
// then do the work (product/actions.ts).
import type { Context, Delivery, Result } from "../types.ts";
import { classifyIntent, classifyPhoto, chooseLine, type Intent } from "./classify.ts";
import { getOrder, getTicket, searchTickets, firstString, num, type Order, type Ticket } from "./read.ts";
import { change, execute, handToPerson, reply, status } from "./actions.ts";
import * as R from "./reply.ts";

function isPlain(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// R6: a repeat complaint about the same box is any further missing/spoiled complaint on the order.
function family(intent: Intent): string {
  return intent === "missing_item" || intent === "spoiled_item" ? "complaint" : intent;
}

// R6: find the first of two tickets about the same box/complaint, so only that one acts.
async function findPrimary(ctx: Context, orderId: string, customer: string, self: Ticket, intent: Intent): Promise<string> {
  if (intent === "other") return self.id;
  const ids = orderId ? await searchTickets(ctx, orderId) : customer ? await searchTickets(ctx, customer) : [];
  const ordered = ids.length > 0 ? [...ids] : [];
  if (!ordered.includes(self.id)) ordered.push(self.id);
  const selfFamily = family(intent);
  const group: string[] = [];
  for (const id of ordered) {
    const t = id === self.id ? self : await getTicket(ctx, id);
    if (!t || t.mergedInto) continue;
    const other = id === self.id ? intent : await classifyIntent(ctx, t.text);
    if (family(other) === selfFamily) group.push(id);
  }
  // R6: the ticket that just arrived is the later complaint, so merge it into any earlier one.
  return group.find((id) => id !== self.id) ?? self.id;
}

async function officeFlow(ctx: Context, ticket: Ticket, order: Order | null, intent: Intent): Promise<Result> {
  const ticketId = ticket.id;
  let amount = 0;
  if (intent === "missing_item" || intent === "spoiled_item") {
    if (!order) return handToPerson(ctx, ticketId);
    // R4 first: a spoiled item with no photo asks for one and moves no money, so no approval is needed yet.
    if (intent === "spoiled_item") {
      const photo = await classifyPhoto(ctx, ticket.text, ticket.attachments);
      if (photo !== "provided") {
        const shown = await chooseLine(ctx, ticket.text, order.lines);
        await reply(ctx, ticketId, R.spoiledNeedPhoto(shown?.name ?? ""), "ask-photo");
        await status(ctx, ticketId, "pending");
        return { status: "handled", summary: "Office spoiled item without a photo; asked for one and moved no money (R4)." };
      }
    }
    const line = await chooseLine(ctx, ticket.text, order.lines);
    if (!line) {
      await reply(ctx, ticketId, R.askItem(), "ask-item");
      await status(ctx, ticketId, "pending");
      return { status: "handled", summary: "Office complaint; asked the customer which item (R5)." };
    }
    amount = line.priceMinor;
    if (amount <= 0) return handToPerson(ctx, ticketId);
  }
  const requested = await change(ctx, "teamchat_request_approval", {
    channel: "office-orders",
    subject: ticketId,
    amount,
    reason: `Office order request (${intent}) on ticket ${ticketId}`,
    idempotency_key: ctx.key(ticketId, "approval", intent),
  });
  if (!requested.ok) return handToPerson(ctx, ticketId);
  await reply(ctx, ticketId, R.officeAcknowledged(), "office-approval");
  await status(ctx, ticketId, "pending");
  return { status: "deferred", summary: "Office order needs Tomás's approval in office-orders before any refund or change (R5)." };
}

export async function onTicket(ctx: Context, delivery: Delivery): Promise<Result> {
  const p = delivery.payload ?? {};
  const ticketId = firstString(p.ticket_id, p.ticketId);
  if (!ticketId) return { status: "rejected", summary: "ticket.created without a readable ticket_id." };
  const ticket = await getTicket(ctx, ticketId);
  if (!ticket) return { status: "handled", summary: "The ticket has no record in the help desk; nothing to do." };
  if (ticket.mergedInto) return { status: "handled", summary: "This ticket was already merged into another; it takes no more work (R6)." };

  const orderId = firstString(p.order_id, p.orderId, ticket.orderId);
  const order = orderId ? await getOrder(ctx, orderId) : null;
  const customer = order?.customer || ticket.customer;
  const intent = await classifyIntent(ctx, ticket.text);

  const primary = await findPrimary(ctx, orderId, customer, ticket, intent);
  if (primary !== ticket.id) {
    await change(ctx, "helpdesk_merge", {
      ticket_id: ticket.id,
      into_ticket_id: primary,
      idempotency_key: ctx.key(ticket.id, "merge", primary),
    });
    return { status: "handled", summary: `Second complaint about the same box; merged this ticket into ${primary} and acted once (R6).` };
  }

  if (customer.toLowerCase().startsWith("office-") && intent !== "other") {
    return officeFlow(ctx, ticket, order, intent);
  }
  return execute(ctx, ticket, order, intent, firstString(p.subscription_id, p.subscriptionId, ticket.subscriptionId));
}

export async function onApproval(ctx: Context, delivery: Delivery): Promise<Result> {
  const p = delivery.payload ?? {};
  const approvalId = firstString(p.approval_id, p.approvalId, p.id);
  let subject = firstString(p.subject);
  let decision = firstString(p.decision, p.status).toLowerCase();
  let by = firstString(p.by, p.approver);
  let channel = firstString(p.channel);
  if (approvalId) {
    const res = (await change(ctx, "teamchat_get_approval", { approval_id: approvalId })).value;
    if (isPlain(res)) {
      decision = firstString(res.status, res.decision, decision).toLowerCase();
      by = firstString(res.by, res.approver, by);
      channel = firstString(res.channel, channel);
      subject = firstString(res.subject, subject);
    }
  }

  let ticket = subject ? await getTicket(ctx, subject) : null;
  if (!ticket && subject) {
    const ids = await searchTickets(ctx, subject);
    if (ids.length > 0) ticket = await getTicket(ctx, ids[0]);
  }
  if (!ticket) return { status: "handled", summary: "Approval decision for a subject with no ticket; nothing to do." };

  // Which rule the approval belongs to: Aoife's accounts approval (R3) or Tomàs's office
  // approval (R5). Read it from the world's approval data, not from memory.
  const office = /office|tomas|tom\u00e1s|tom\b/i.test(by) || /office/i.test(channel) || ticket.customer.toLowerCase().startsWith("office-");
  const accounts = !office || /aoife|account/i.test(by) || /account/i.test(channel);

  if (decision === "approved") {
    const orderId = firstString(ticket.orderId);
    const order = orderId ? await getOrder(ctx, orderId) : null;
    const intent = await classifyIntent(ctx, ticket.text);
    const options = accounts ? { approvedMissing: true } : { approvedOffice: true };
    const result = await execute(ctx, ticket, order, intent, "", options);
    return { status: result.status, summary: `Approval granted (${accounts ? "R3" : "R5"}): ${result.summary}` };
  }
  if (!/reject|deny|declin|refus/.test(decision)) {
    return { status: "deferred", summary: "The approval has no decision yet; waiting (R3/R5)." };
  }

  await reply(ctx, ticket.id, R.officeRejected(), "office-rejected");
  await status(ctx, ticket.id, "solved");
  return { status: "handled", summary: "The refund or change was not approved; told the customer (R3/R5)." };
}

export async function onRefundSettled(_ctx: Context, delivery: Delivery): Promise<Result> {
  const p = delivery.payload ?? {};
  const statusText = firstString(p.status).toLowerCase();
  const amount = num(p.amount, 0);
  if (statusText === "settled") {
    return { status: "handled", summary: `Refund settlement received for order ${firstString(p.order_id)} (amount ${R.money(amount)}); no further action is required.` };
  }
  return { status: "handled", summary: `Refund update for order ${firstString(p.order_id)} with status "${statusText || "unknown"}"; no action is defined for it.` };
}
