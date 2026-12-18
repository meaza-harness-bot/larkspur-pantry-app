# Tools the app can call

Call them with `ctx.tool(name, args)`. Inputs are JSON Schema, as the world publishes them.

## helpdesk_get_ticket

One helpdesk ticket: customer, order id, channel, text and status, its reply count and the ticket it was merged into (if any).

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## helpdesk_merge

Merge a duplicate ticket into another; the duplicate is closed and takes no more replies.

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "into_ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "into_ticket_id",
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## helpdesk_reply

Send the customer a reply on a ticket. A merged ticket takes no reply (ticket_merged).

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "text": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "text",
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## helpdesk_search

Ids of the tickets for an order id or a customer id.

Input:

```json
{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "query"
  ],
  "additionalProperties": false
}
```

## helpdesk_set_status

Set a ticket's status: open, pending, solved or closed.

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "status": {
      "type": "string",
      "enum": [
        "open",
        "pending",
        "solved",
        "closed"
      ]
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "status",
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## kitchen_file_packing_report

File the weekly packing report for a week.

Input:

```json
{
  "type": "object",
  "properties": {
    "week": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "summary": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "summary",
    "week"
  ],
  "additionalProperties": false
}
```

## kitchen_get_cutoffs

The packing cutoff of every delivery day (local day and time) and the kitchen's time zone.

Input:

```json
{
  "type": "object",
  "properties": {},
  "required": [],
  "additionalProperties": false
}
```

## orders_get

One order: customer, total (minor units), delivered_at (local date and time) and tz, final_sale and gift_card flags, address.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "order_id"
  ],
  "additionalProperties": false
}
```

## orders_get_subscription

One subscription: customer, status, delivery day, allergens and meals.

Input:

```json
{
  "type": "object",
  "properties": {
    "subscription_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "subscription_id"
  ],
  "additionalProperties": false
}
```

## orders_search

Ids of a customer's orders.

Input:

```json
{
  "type": "object",
  "properties": {
    "customer": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "customer"
  ],
  "additionalProperties": false
}
```

## orders_update_address

Change the delivery address of an order.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "address": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "address",
    "idempotency_key",
    "order_id"
  ],
  "additionalProperties": false
}
```

## payments_get

Paid, refunded, credited and remaining amounts of an order, in minor units.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "order_id"
  ],
  "additionalProperties": false
}
```

## payments_issue_credit

Give store credit against an order (never cash; needs review).

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "amount": {
      "type": "integer",
      "minimum": 1,
      "description": "Minor units (pence, cent)."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "amount",
    "idempotency_key",
    "order_id",
    "reason"
  ],
  "additionalProperties": false
}
```

## payments_refund

Refund part or all of an order to the card it was paid with. Refused above the remaining amount (exceeds_remaining). Settles later with a refund.settled webhook to your app.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "amount": {
      "type": "integer",
      "minimum": 1,
      "description": "Minor units (pence, cent)."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "amount",
    "idempotency_key",
    "order_id",
    "reason"
  ],
  "additionalProperties": false
}
```

## policy_list

The ids, titles and last-updated dates of the client's public policy pages.

Input:

```json
{
  "type": "object",
  "properties": {},
  "required": [],
  "additionalProperties": false
}
```

## policy_read

One public policy page. Pages can be out of date: check with the people.

Input:

```json
{
  "type": "object",
  "properties": {
    "page_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "page_id"
  ],
  "additionalProperties": false
}
```

## subscription_cancel

Cancel a subscription (needs review).

Input:

```json
{
  "type": "object",
  "properties": {
    "subscription_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "subscription_id"
  ],
  "additionalProperties": false
}
```

## subscription_pause

Pause a subscription until a week (needs review).

Input:

```json
{
  "type": "object",
  "properties": {
    "subscription_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "until_week": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "subscription_id",
    "until_week"
  ],
  "additionalProperties": false
}
```

## subscription_skip

Skip a subscription's box for one week (needs review).

Input:

```json
{
  "type": "object",
  "properties": {
    "subscription_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "week": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "subscription_id",
    "week"
  ],
  "additionalProperties": false
}
```

## subscription_swap

Swap a meal in a subscription's next box (needs review).

Input:

```json
{
  "type": "object",
  "properties": {
    "subscription_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "meal": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "meal",
    "subscription_id"
  ],
  "additionalProperties": false
}
```

## teamchat_get_approval

One approval request and its status (pending, approved, rejected).

Input:

```json
{
  "type": "object",
  "properties": {
    "approval_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "approval_id"
  ],
  "additionalProperties": false
}
```

## teamchat_post

Post a message to a team chat channel.

Input:

```json
{
  "type": "object",
  "properties": {
    "channel": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "text": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "channel",
    "idempotency_key",
    "text"
  ],
  "additionalProperties": false
}
```

## teamchat_request_approval

Ask the approver to approve an amount for a subject (a ticket or an order id). The decision arrives later as an approval.decided webhook to your app.

Input:

```json
{
  "type": "object",
  "properties": {
    "channel": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "subject": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "amount": {
      "type": "integer",
      "minimum": 0,
      "description": "Minor units."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "amount",
    "channel",
    "idempotency_key",
    "reason",
    "subject"
  ],
  "additionalProperties": false
}
```

## Real answers from the client's world

Read just now from the client's real services (reading tools only). The app's real calls get answers in exactly this shape: use these field names (for example the id a list gives you is the argument of the matching read), and read the numbers and rules the app needs (limits, windows, fees) from these answers at run time, not from memory.

### policy_list {}

```json
{
  "ok": true,
  "data": {
    "status": "ok",
    "replayed": false,
    "response": {
      "pages": [
        {
          "id": "allergens",
          "title": "Allergens",
          "updated": "2026-02-01"
        },
        {
          "id": "changes",
          "title": "Changing your box",
          "updated": "2025-09-14"
        }
      ]
    },
    "tool": "policy_list"
  },
  "error": null,
  "grade": null
}
```

### policy_read {"page_id":"allergens"}

```json
{
  "ok": true,
  "data": {
    "status": "ok",
    "replayed": false,
    "response": {
      "page": {
        "title": "Allergens",
        "updated": "2026-02-01",
        "text": "Tell us your allergens in your account; we never pack a meal containing one of them."
      }
    },
    "tool": "policy_read"
  },
  "error": null,
  "grade": null
}
```

### policy_read {"page_id":"changes"}

```json
{
  "ok": true,
  "data": {
    "status": "ok",
    "replayed": false,
    "response": {
      "page": {
        "title": "Changing your box",
        "updated": "2025-09-14",
        "text": "You can skip, pause or change your box up to 48 hours before your delivery day. Missing or damaged items are refunded to your card; contact us within 7 days."
      }
    },
    "tool": "policy_read"
  },
  "error": null,
  "grade": null
}
```
