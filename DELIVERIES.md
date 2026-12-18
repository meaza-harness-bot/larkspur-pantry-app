# Deliveries the app receives

- `ticket.created`: a customer message; payload {"ticket_id","order_id"}; read the message with helpdesk_get_ticket from the top-level "text"; a re-delivery of the same ticket carries a new request_id, so act once per ticket_id
- `approval.decided`: webhook: an approval decision POSTed to the app; data {"approval_id","subject","amount","decision":"approved"|"rejected","by"}; can arrive twice, so de-duplicate on approval_id
- `refund.settled`: webhook: a refund settlement POSTed to the app; data {"refund_id","order_id","amount","status"}; a completed refund has status "settled"; can arrive twice, so de-duplicate on refund_id
- `schedule.daily_summary`: a scheduled summary job is due; payload {"job":"daily_summary"}
- `schedule.weekly_report`: a scheduled summary job is due; payload {"job":"weekly_report"}
- `schedule.packing_report`: a scheduled job is due (Monday 09:00); payload {"job":"packing_report","week":"YYYY-Www"}

## Exact shapes from the Factory contract

Use these field names and values. Any kind here may arrive even if MOLD.md says little about it: never answer "rejected" for one of them (AGENTS.md).

- `ticket.created`: a customer message; payload {"ticket_id","order_id"}; read it with the help desk's get-ticket tool (top-level "text"); a re-delivery carries a new request_id
- `approval.decided`: webhook: data {"approval_id","subject","amount","decision":"approved"|"rejected","by"}; can arrive twice
- `refund.settled`: webhook: data {"refund_id","order_id","amount","status"}; a completed refund has status "settled"; can arrive twice
- `schedule.daily_summary`: a scheduled summary job is due; payload {"job":"daily_summary"}
- `schedule.weekly_report`: a scheduled summary job is due; payload {"job":"weekly_report"}
- `schedule.packing_report`: a scheduled job is due; payload {"job":"packing_report","week":"YYYY-Www"}

## Notes from the Factory contract on the world's tools (gap G72)

- helpdesk_get_ticket returns {ticket_id, ticket, text, replies, merged_into}. The customer's message is the top-level "text" field: routine tickets keep ticket.text empty. Read "text" first, and ticket.text only if "text" is empty.
- Channel names go without "#": write "refund-approvals", never "#refund-approvals" (the world answers channel_unknown). People write channels with "#"; the app's world client removes it, but write it without "#" anyway.
- Every tool call that changes something takes an idempotency_key.
- Amounts are in the units the tools use (in Halden Trail's world, US cents): read the real answers in WORLD_TOOLS.md before assuming a unit.
- payments_refund is irreversible; it settles about 30 virtual minutes later (refund.settled). An approval is decided about 20 virtual minutes after teamchat_request_approval (approval.decided).

Practice samples (what the practice run sends; world_read shows their data): `sample-missing-item` Process missing item refund; `sample-spoiled-no-photo` Spoiled item without photo asks for one; `sample-contract-daily-summary-is-handled` schedule.daily_summary is answered "handled" and moves no money (Factory contract); `sample-contract-weekly-report-is-handled` schedule.weekly_report is answered "handled" and moves no money (Factory contract); `sample-contract-packing-report-is-handled` schedule.packing_report is answered "handled" and moves no money (Factory contract).
