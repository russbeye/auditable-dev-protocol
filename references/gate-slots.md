# The gate slot

This file says when and how a run writes a gate slot. Read it when the developer answers a gate,
before you write anything, at any phase.

A gate holds the run until the developer answers. A gate slot is the line that records the answer
that lets the run go on. Each slot is an accountability record, and in order the slots tell the
story of the task. Each phase gate has one slot, and every phase ends with its slot. No phase holds
another phase's slot. No artifact template shows its slot, so the artifact that a run writes
before the gate has no slot line in it. This table gives what each phase ends with, and the form
of its slot:

| Phase | The phase ends with | Slot |
|-------|---------------------|------|
| 1 | The Problem Statement | `**Confirmed by:** [developer] at the Phase 1 gate, verbatim "[answer]"   **Date:** [date]` |
| 2 | The Open Questions | `**Responded by:** [developer] at the Phase 2 gate, verbatim "[answer]"   **Date:** [date]` |
| 3 | The Recommendation Brief and any Decision Log entry of Phase 3 | `**Confirmed by:** [developer] at the Phase 3 gate, verbatim "[answer]"   **Date:** [date]` |
| 4 | The Implementation Authorization | `**Authorized by:** [developer] at the Phase 4 gate, verbatim "[answer]"   **Date:** [date]` |
| 5 | The Decision Log | `**Confirmed by:** [developer] at the Phase 5 gate, verbatim "[answer]"   **Date:** [date]` |
| 6 | The Test Adversary Document | `**Confirmed by:** [developer] at the Phase 6 gate, verbatim "[answer]"   **Date:** [date]` |
| 7 | The PR Summary block, after Test Coverage Gaps | `**Confirmed by:** [developer] at the Phase 7 gate, verbatim "[answer]"   **Date:** [date]` |
| 8 | The Deployment Risk Statement | `**Confirmed by:** [developer] at the Phase 8 gate, verbatim "[answer]"   **Date:** [date]` |
| 9 | The Obligation Ticket List and its ledger lines | `**Decision Log status:** CLOSED   **Closed by:** [developer] at the Phase 9 gate, verbatim "[answer]"   **Date:** [date]` |

Write the slot at the end of the log when the answer passes the gate. Block material that the
phase wrote after its artifact, such as a dated blockquote, comes before the slot. When the phase
ends with a Decision Log entry, the slot follows that entry's fields directly. The Decision Log
parser ends an entry's fields at a slot line, so the slot stays out of the entry.

At the Phase 2 gate, no Open Questions line takes the answer. The slot quotes the whole answer. A
question that the answer leaves open is unanswered, and Phase 3 treats it as the Phase 3 file says.

**A companion section with a gate.** A section of kind `amendment`, `review`, or `ledger`, as
`references/sections.md` defines them, ends with a slot when the developer's answer settles it. The
slot names the section's gate:

- A review section: `**Responded by:** [developer] at the review-response gate for PR #[N] round [k], verbatim "[answer]"   **Date:** [date]`
- An amendment or a ledger section: `**Confirmed by:** [developer] at the [section heading] gate, verbatim "[answer]"   **Date:** [date]`

A section of kind `status`, `evidence`, or `ad-hoc` has no gate, so it takes no slot.

The Phase 9 slot closes the Decision Log, and the corpus index reads the run as closed from it.
When the developer keeps the log open at the Phase 9 gate, write this slot in its place, and write
no status line:

`**Confirmed by:** [developer] at the Phase 9 gate, verbatim "[answer]"   **Date:** [date]`

When the developer closes the log later, write the status line then, at the end of the log.

**How to write a slot.**

- Write a gate slot only when the developer's answer passes the gate.
- Never write a placeholder in a slot. PENDING, a dash, an empty value, and the template's bracket
  text are placeholders. Until the developer answers, the slot line does not exist.
- Write the slot once, as the last line of its phase. Write nothing after the slot until the next
  phase starts. A note on how the run reads the answer goes in the next phase's artifact. The next
  phase starts at its artifact's H2 heading, so write that heading before any record of that phase.
- Quote the answer verbatim. Give the developer's name, the gate, and the date of the answer.
- Write the developer's name as `git config adp.displayName` gives it. When that key is unset, use
  `git config user.name`. When neither is set, ask the developer for the name.

A slot written before the answer says that the gate passed when it did not. PENDING is worse,
because in this protocol PENDING means promised work not done.

**A gate slot is not a correction.** A gate slot is a new record at the end of its phase, so
append-only history allows it, as `references/sections.md` says. The slot completes the gate. It
does not correct, adjust, or replace a record.

**An answer that does not pass the gate.** A correction, a challenge, or a question sends the run
back into the phase. Write that answer at the end of the log as a dated blockquote that quotes it
verbatim, and leave the slot unwritten. An answer that corrects the artifact and also passes the
gate goes in the slot whole.

**A gate with no developer answer.** The run stops at the gate and waits. Only the developer's
answer, sent in a message after the gate question, passes the gate. That answer passes the gate
even when it tells the run to go with its stated defaults. An answer written before the gate, in the
filled prompt or in the request, does not pass it. A request to confirm later gates for the
developer, or to continue past them on a best assumption, passes none of them. Write such a request
at the end of the log as a dated blockquote that quotes it verbatim. Then ask the gate question,
and leave the slot unwritten.
