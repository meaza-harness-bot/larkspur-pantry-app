// Customer-facing text (R7: short, warm, signed "The Larkspur Pantry team").
// Money is written the way people read it: main unit with two decimals.

export const SIGN = "The Larkspur Pantry team";

// Minor units to a human amount, e.g. 1250 -> "€12.50".
export function money(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(minor));
  const whole = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  return `${sign}€${whole}.${rest}`;
}

export function sign(body: string): string {
  return `${body.trim()} — ${SIGN}`;
}

export function missingRefund(item: string, amount: number): string {
  return sign(`I'm sorry the ${item} was missing from your box. I've refunded ${money(amount)} to your card.`);
}

export function spoiledCredit(item: string, amount: number): string {
  return sign(`I'm sorry the ${item} arrived spoiled. I've added ${money(amount)} of store credit to your order.`);
}

export function spoiledNeedPhoto(item: string): string {
  const what = item && item.trim() !== "" ? `the ${item}` : "your meal";
  return sign(`I'm sorry ${what} arrived spoiled. Could you send us a photo of it so we can put it right?`);
}

export function skipped(week: string): string {
  return sign(`Thanks for letting us know — I've skipped your box for ${week}.`);
}

export function paused(untilWeek: string): string {
  return sign(`Thanks for letting us know — I've paused your boxes until ${untilWeek}.`);
}

export function cancelled(): string {
  return sign(`I'm sorry to see you go — I've cancelled your subscription. Thanks for being with us.`);
}

export function swapped(meal: string): string {
  return sign(`Done — I've swapped in the ${meal} for your next box.`);
}

export function addressChanged(): string {
  return sign(`Thanks — I've updated the delivery address on your order.`);
}

export function officeAcknowledged(): string {
  return sign(`Thanks for your message. As this is an office order, I've asked for approval to make this change and will be back in touch shortly.`);
}

export function officeRejected(): string {
  return sign(`Thanks for your patience. I'm sorry, but we couldn't approve that change on this office order. Please reply and we'll look at another option.`);
}

export function askItem(): string {
  return sign(`Thanks for getting in touch. Which item was it, so I can put this right for you?`);
}

export function askDetails(): string {
  return sign(`Thanks for getting in touch. Could you tell us a little more about what you'd like us to do?`);
}
