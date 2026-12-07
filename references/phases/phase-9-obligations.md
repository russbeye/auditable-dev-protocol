## Phase 9: Obligations

**Do:** After the Phase 8 gate, review every OPEN or UNVALIDATED Decision Log assumption. Each assumption
that implementation did not resolve becomes an Obligation Ticket. An Obligation Ticket is a
first-class work item that traces back to the Decision Log entry that created it.

**Gate:** The Decision Log is marked CLOSED only when every entry is VALIDATED, INVALIDATED, or
ticketed. No entry stays OPEN without a ticket. Then build the PR body, and ask the developer whether
to open the PR ready for review or to mark the draft ready, as `<skill-dir>/references/pull-request.md`
says.
