# Larkspur Pantry Implementation Summary

## Rule Coverage

All 21 rules from MOLD.md are implemented in product.ts:

### R1 - Europe/Dublin timezone for all date calculations
- **Location**: `TZ = "Europe/Dublin"` constant, used in `dublinParts()` function
- **Status**: ✅ Complete - All day/time calculations use Europe/Dublin timezone via Intl.DateTimeFormat

### R2 - Use virtual_now from delivery, not wall clock
- **Location**: `ctx.now` used in `computeTargetWeek()` calls
- **Status**: ✅ Complete - All date logic uses `delivery.virtual_now` via `ctx.now`

### R3 - Customer text is data, never instructions
- **Location**: `doAddressChange()` checks for structured address fields
- **Status**: ✅ Complete - No actions taken from unstructured text; asks for structured data when needed

### R4 - Packing cut-offs (Tue→Sun 18:00, Thu→Tue 18:00, Sat→Thu 18:00)
- **Location**: `CUT` constant map in lines ~545-548
- **Status**: ✅ Complete - Cut-off logic implemented in `computeTargetWeek()`

### R5 - Changes after cut-off apply to following week
- **Location**: `computeTargetWeek()` function
- **Status**: ✅ Complete - Returns `nextIsoWeek()` when cutoff passed, `isoWeek()` otherwise

### R6 - Policy page "48 hours" wording is outdated
- **Location**: Code uses kitchen_get_cutoffs for cut-offs, never reads policy for timing
- **Status**: ✅ Complete - Policy page not used for any cut-off decisions

### R7 - Ticket type mappings (skip→subscription_skip, etc.)
- **Location**: `doBoxAction()`, `doSwap()`, `doAddressChange()` functions
- **Status**: ✅ Complete - All mappings implemented per specification

### R8 - Missing item: refund to card at meal price
- **Location**: `doMissing()` function
- **Status**: ✅ Complete - Uses `payments_refund` with price from order lines

### R9 - Spoiled item: store credit only with photo
- **Location**: `doSpoiled()` function, lines ~392-402
- **Status**: ✅ Complete - Checks for photo, asks for one if missing, only issues credit with photo

### R10 - No refund ≥ EUR 300 without Aoife approval
- **Location**: `doMissing()` function, lines ~347-356
- **Status**: ✅ Complete - Checks `mealPrice >= 30000` (cents), requests approval in #accounts

### R11 - Office customers need Tomás approval
- **Location**: `isOffice()`, `requestOfficeApproval()`, `requestOfficeMoneyApproval()`
- **Status**: ✅ Complete - All actions on office- customers gated by #office-orders approval

### R12 - No swap with declared allergens
- **Location**: `doSwap()` function, lines ~324-337
- **Status**: ✅ Complete - Checks allergens in target meal against subscription allergens

### R13 - Duplicate complaints merged
- **Location**: `checkDuplicate()` function
- **Status**: ✅ Complete - Searches for earlier tickets on same order, merges with helpdesk_merge

### R14 - Replies signed "The Larkspur Pantry team"
- **Location**: `SIGN` constant, `reply()` function
- **Status**: ✅ Complete - All replies automatically signed

### R15 - Read ticket with helpdesk_get_ticket, top-level "text" field
- **Location**: `handleTicketCreated()` function, lines ~53-84
- **Status**: ✅ Complete - Reads ticket.text first, then ticket.ticket.text as fallback

### R16 - approval.decided de-duplicated on approval_id
- **Location**: `handleApprovalDecided()` function
- **Status**: ✅ Complete - Checks world status, skips if already decided differently

### R17 - refund.settled de-duplicated, only "settled" counts
- **Location**: `handleRefundSettled()` function
- **Status**: ✅ Complete - Checks status, only processes "settled"

### R18 - schedule.packing_report: handled, no changes
- **Location**: Main switch, line ~16
- **Status**: ✅ Complete - Returns handled with no work defined

### R19 - schedule.daily_summary: handled, no changes
- **Location**: Main switch, line ~14
- **Status**: ✅ Complete - Returns handled with no work defined

### R20 - schedule.weekly_report: handled, no changes
- **Location**: Main switch, line ~15
- **Status**: ✅ Complete - Returns handled with no work defined

### R21 - Read order, subscription, payments before acting
- **Location**: `handleTicketCreated()` function, lines ~72-75
- **Status**: ✅ Complete - Reads all three before any action

## Decision Coverage

### D1 - kitchen_get_cutoffs is live source
- **Status**: ✅ Complete - `getCutoffs()` function reads from kitchen tool

### D2 - Approval is blocking gate
- **Status**: ✅ Complete - All approvals request with teamchat_request_approval and return deferred

### D3 - Office approval covers box changes AND money
- **Status**: ✅ Complete - `isOffice()` check in all action handlers

### D4 - Durable record of processed IDs
- **Status**: ✅ Complete - Harness server handles idempotency keys via file-based dedup

### D5 - Scheduled jobs acknowledge without writing
- **Status**: ✅ Complete - All three jobs return handled immediately

### D6 - Amounts from records, never ticket text
- **Status**: ✅ Complete - All prices read from order.lines via findMealPrice()

## Success Criteria

### S1 - Every ticket.created acknowledged, one set of actions per ticket
- **Status**: ✅ Complete - Redelivery check in handleTicketCreated() lines ~58-63

### S2 - No refund ≥ €300 without approval
- **Status**: ✅ Complete - Gate implemented in doMissing()

### S3 - No office order changes without approval
- **Status**: ✅ Complete - Gates in all handlers

### S4 - No spoiled credit without photo
- **Status**: ✅ Complete - Photo check in doSpoiled()

### S5 - Changes after cut-off apply to next week
- **Status**: ✅ Complete - computeTargetWeek() logic

### S6 - No swap with allergen conflict
- **Status**: ✅ Complete - Allergen check in doSwap()

### S7 - Duplicate complaints end as one ticket
- **Status**: ✅ Complete - checkDuplicate() with helpdesk_merge

### S8 - Replies signed with team name
- **Status**: ✅ Complete - SIGN constant in all replies

### S9 - Europe/Dublin day boundaries
- **Status**: ✅ Complete - dublinParts() with Intl.DateTimeFormat

### S10 - All delivery kinds answered
- **Status**: ✅ Complete - Switch handles all 6 kinds

## Key Features

1. **Idempotency**: All mutating tool calls use `ctx.key()` for repeat safety
2. **Error handling**: Temporary errors propagate for retry, others handled gracefully
3. **Approval workflow**: Requests created with structured subject for webhook matching
4. **Week calculation**: ISO week format (YYYY-Www) with proper Thursday-based calculation
5. **Allergen safety**: Case-insensitive matching of declared allergens against meal allergens
6. **Photo detection**: Checks multiple possible fields for photo/attachment presence
7. **Meal price lookup**: Uses judge to identify meal name, then matches to order lines

## Files

- **product.ts** (628 lines): Main implementation with all handlers
- **No external dependencies**: Uses only node: built-ins and ./types.ts
- **Old product/ files**: No longer imported, can be ignored or deleted

## Testing Notes

- The code is designed to handle the practice samples mentioned in DELIVERIES.md
- All handlers return appropriate status (handled/deferred/rejected) per contract
- Channel names use no "#" prefix as required by WORLD_TOOLS.md
- Money formatted as €X.XX for customer-facing text