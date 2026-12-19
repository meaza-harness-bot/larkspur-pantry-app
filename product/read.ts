// Reading and normalising the world's answers. The real tool answers are wrapped and
// sometimes keyed differently, so this file looks in the likely places and never guesses units:
// order `total` and payments are minor units; an order line's price may be text in the main unit.
import type { Context } from "../types.ts";

export type Read<T> = { ok: true; value: T } | { ok: false; notFound: boolean; error: unknown };

function isPlain(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function asArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (isPlain(value)) return Object.values(value);
  return [];
}

export function firstString(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim() !== "") return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return "";
}

export function firstDefined(...values: unknown[]): unknown {
  for (const v of values) if (v !== undefined && v !== null) return v;
  return undefined;
}

export function num(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number.parseFloat(value.replace(/[^0-9.,-]/g, "").replace(",", "."));
    if (Number.isFinite(n)) return Math.round(n);
  }
  return fallback;
}

// A price to minor units. Order lines in this world can carry the price as text in the main
// unit ("12.50"); other places count minor units. Strings with a decimal point are main units.
export function priceToMinor(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? Math.round(value) : Math.round(value * 100);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const cleaned = value.replace(/[^0-9.,-]/g, "").replace(",", ".");
    const n = Number.parseFloat(cleaned);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100);
  }
  return 0;
}

export async function read<T>(ctx: Context, name: string, args: Record<string, unknown>): Promise<Read<T>> {
  try {
    const value = (await ctx.tool(name, args)) as T;
    return { ok: true, value };
  } catch (error) {
    if (ctx.temporary(error)) throw error;
    const message = String((error as Error)?.message ?? error);
    return { ok: false, notFound: /not[_ ]?found|no record/i.test(message), error };
  }
}

export type Line = { id: string; name: string; priceMinor: number; raw: any };
export type Ticket = {
  id: string; text: string; customer: string; orderId: string; status: string;
  replies: number; mergedInto: string; channel: string; subscriptionId: string; attachments: any[]; raw: any;
};
export type Order = {
  id: string; customer: string; totalMinor: number; deliveredAt: string; tz: string;
  address: string; subscriptionId: string; lines: Line[]; raw: any;
};
export type Subscription = {
  id: string; customer: string; status: string; deliveryDay: string; meals: string[]; raw: any;
};
export type Payments = { paid: number; refunded: number; credited: number; remaining: number; raw: any };

export async function getTicket(ctx: Context, ticketId: string): Promise<Ticket | null> {
  const res = await read<any>(ctx, "helpdesk_get_ticket", { ticket_id: ticketId });
  if (!res.ok) return null;
  const a = res.value ?? {};
  const t = isPlain(a.ticket) ? a.ticket : {};
  const text = firstString(a.text, t.text, a.message, t.message, a.body, t.body);
  const attachments = asArray(firstDefined(a.attachments, t.attachments, a.photos, t.photos));
  const repliesRaw = firstDefined(a.replies, t.replies, a.reply_count, t.reply_count);
  return {
    id: firstString(a.ticket_id, t.ticket_id, ticketId),
    text,
    customer: firstString(t.customer, a.customer, t.customer_id, a.customer_id),
    orderId: firstString(t.order_id, a.order_id, t.order, a.order),
    status: firstString(t.status, a.status),
    replies: Array.isArray(repliesRaw) ? repliesRaw.length : num(repliesRaw, 0),
    mergedInto: firstString(t.merged_into, a.merged_into, t.merged_into_id, a.merged_into_id),
    channel: firstString(t.channel, a.channel),
    subscriptionId: firstString(t.subscription_id, a.subscription_id, t.subscription, a.subscription),
    attachments,
    raw: a,
  };
}

export async function getOrder(ctx: Context, orderId: string): Promise<Order | null> {
  const res = await read<any>(ctx, "orders_get", { order_id: orderId });
  if (!res.ok) return null;
  const a = res.value ?? {};
  const o = isPlain(a.order) ? a.order : a;
  const rawLines = firstDefined(
    o.lines, o.items, o.order_lines, o.line_items, o.contents, o.basket, o.meals, o.products,
    o.box_items, o.selected_meals, o.entries, o.lineItems, o.orderLines,
    a.lines, a.items, a.order_lines, a.line_items, a.contents, a.basket, a.meals, a.products,
  );
  const lines: Line[] = asArray(rawLines).map((l, i) => {
    const line = isPlain(l) ? l : {};
    const minor = firstDefined(
      line.price_minor, line.amount_minor, line.unit_price_minor, line.price_cents, line.total_minor, line.line_total_minor,
    );
    const major = firstDefined(
      line.price, line.amount, line.unit_price, line.meal_price, line.unit_price_amount,
      line.total, line.line_total, line.cost, line.value,
      isPlain(line.price) ? firstDefined(line.price.amount, line.price.value, line.price.unit, line.price.total) : undefined,
    );
    return {
      id: firstString(line.line_id, line.id, line.item_id, `${orderId}-line-${i + 1}`),
      name: typeof l === "string" ? l : firstString(line.name, line.item_name, line.meal, line.meal_name, line.title, line.item, line.product, line.product_name, line.description, line.label, line.dish, line.dish_name),
      priceMinor: minor !== undefined ? num(minor, 0) : priceToMinor(major),
      raw: line,
    };
  });
  return {
    id: firstString(o.order_id, o.id, orderId),
    customer: firstString(o.customer, o.customer_id, a.customer),
    totalMinor: num(firstDefined(o.total, o.total_minor, a.total), 0),
    deliveredAt: firstString(o.delivered_at, o.delivery_at, o.delivery_date, a.delivered_at),
    tz: firstString(o.tz, o.time_zone, a.tz),
    address: firstString(o.address, o.delivery_address, a.address),
    subscriptionId: firstString(
      o.subscription_id, a.subscription_id,
      isPlain(o.subscription) ? o.subscription.subscription_id : undefined,
      isPlain(o.subscription) ? o.subscription.id : undefined,
    ),
    lines,
    raw: o,
  };
}

export async function getSubscription(ctx: Context, subscriptionId: string): Promise<Subscription | null> {
  const res = await read<any>(ctx, "orders_get_subscription", { subscription_id: subscriptionId });
  if (!res.ok) return null;
  const a = res.value ?? {};
  const s = isPlain(a.subscription) ? a.subscription : a;
  const mealsRaw = firstDefined(s.meals, s.meal_names, s.available_meals, s.menu, a.meals);
  const meals = asArray(mealsRaw).map((m) =>
    typeof m === "string" ? m : firstString(isPlain(m) ? m.name : "", isPlain(m) ? m.meal : "", isPlain(m) ? m.title : "")
  ).filter((m) => m !== "");
  return {
    id: firstString(s.subscription_id, s.id, subscriptionId),
    customer: firstString(s.customer, s.customer_id, a.customer),
    status: firstString(s.status, a.status),
    deliveryDay: firstString(
      s.delivery_day, s.deliveryDay, s.delivery_day_name, s.delivery_weekday, s.weekday,
      s.day, s.delivery, s.delivery_day_of_week, a.delivery_day,
    ),
    meals,
    raw: s,
  };
}

export async function getPayments(ctx: Context, orderId: string): Promise<Payments | null> {
  const res = await read<any>(ctx, "payments_get", { order_id: orderId });
  if (!res.ok) return null;
  const a = res.value ?? {};
  const p = isPlain(a.payments) ? a.payments : a;
  return {
    paid: num(firstDefined(p.paid, p.paid_minor, p.paid_amount, p.amount_paid, a.paid), 0),
    refunded: num(firstDefined(p.refunded, p.refunded_minor, p.refunded_amount, p.amount_refunded, a.refunded), 0),
    credited: num(firstDefined(p.credited, p.credited_minor, p.credit, p.credited_amount, p.amount_credited, a.credited), 0),
    remaining: num(firstDefined(p.remaining, p.remaining_minor, p.remaining_amount, p.amount_remaining, a.remaining), 0),
    raw: p,
  };
}

export async function searchTickets(ctx: Context, query: string): Promise<string[]> {
  const res = await read<any>(ctx, "helpdesk_search", { query });
  if (!res.ok) return [];
  const a = res.value ?? {};
  if (typeof res.value === "string") return [res.value];
  const list = firstDefined(a.tickets, a.ticket_ids, a.ids, a.results, a.matches, Array.isArray(res.value) ? res.value : undefined);
  return asArray(list).map((v) => (typeof v === "string" ? v : firstString(v?.ticket_id, v?.id))).filter((v) => v !== "");
}

export type OrderLookup = { subscriptionIds: string[]; orderIds: string[] };

// orders_search returns the ids behind a customer (the world may give order ids, a subscription
// id, or both; the practice copy answers {"subscription_id": "sub-..."}).
export async function searchOrders(ctx: Context, customer: string): Promise<OrderLookup> {
  const res = await read<any>(ctx, "orders_search", { customer });
  if (!res.ok) return { subscriptionIds: [], orderIds: [] };
  const subscriptionIds: string[] = [];
  const orderIds: string[] = [];
  const add = (list: string[], id: string) => {
    if (id && !list.includes(id)) list.push(id);
  };
  const visit = (x: unknown): void => {
    if (typeof x === "string") {
      if (/sub/i.test(x)) add(subscriptionIds, x);
      else add(orderIds, x);
      return;
    }
    if (Array.isArray(x)) {
      for (const item of x) visit(item);
      return;
    }
    if (isPlain(x)) {
      add(subscriptionIds, firstString(x.subscription_id, x.subscriptionId));
      add(orderIds, firstString(x.order_id, x.orderId));
      for (const key of ["orders", "subscriptions", "results", "ids", "order_ids", "subscription_ids"]) {
        if (x[key] !== undefined) visit(x[key]);
      }
    }
  };
  visit(res.value);
  return { subscriptionIds, orderIds };
}
