# The gate slot

This file says when and how a run writes a gate slot. Read it when the developer answers a gate,
before you write anything, at any phase.

A gate holds the run until the developer answers. A gate slot is the line in an artifact that
records the answer that lets the run go on. Each phase gate has one slot. No artifact template
shows its slot, so the artifact that a run writes before the gate has no slot line in it. This
table gives the position and the form of each slot:

| Phase | Position | Slot |
|-------|----------|------|
| 1 | The last line of the Problem Statement | `**Confirmed by:** [developer] at the Phase 1 gate, verbatim "[answer]"   **Date:** [date]` |
| 2 | The end of each line under Open Questions | ` → [the developer's answer, verbatim, OR: UNANSWERED — carried to Phase 3]` |
| 3 | The last line of the Recommendation Brief | `**Confirmed by:** [developer] at the Phase 3 gate, verbatim "[answer]"   **Date:** [date]` |
| 4 | The last line of the Implementation Authorization | `**Authorized by:** [developer] at the Phase 4 gate, verbatim "[answer]"   **Date:** [date]` |
| 5 | Below the H2 heading of the next section that the run writes, after any Phase 5 block material | `**Confirmed by:** [developer] at the Phase 5 gate, verbatim "[answer]"   **Date:** [date]` |
| 6 | The last line of the Test Adversary Document | `**Confirmed by:** [developer] at the Phase 6 gate, verbatim "[answer]"   **Date:** [date]` |
| 7 | The last line of the PR Summary block, after Test Coverage Gaps | `**Confirmed by:** [developer] at the Phase 7 gate, verbatim "[answer]"   **Date:** [date]` |
| 8 | The last line of the Deployment Risk Statement | `**Confirmed by:** [developer] at the Phase 8 gate, verbatim "[answer]"   **Date:** [date]` |
| 9 | The last line of the Obligation Ticket List | `**Decision Log status:** CLOSED   **Closed by:** [developer] at the Phase 9 gate, verbatim "[answer]"   **Date:** [date]` |

The Phase 5 slot never goes above that heading. There it follows the last Decision Log entry, and
the Decision Log parser reads the slot as one more field of that entry. A gate slot is the last line
of its phase. So Phase 5 block material, such as a dated blockquote, goes below that heading first.
The Phase 5 slot follows it, and the next section's template text follows the slot.

The Phase 9 slot closes the Decision Log, and the corpus index reads the run as closed from it.
When the developer keeps the log open at the Phase 9 gate, write this slot in its place, and write
no status line:

`**Confirmed by:** [developer] at the Phase 9 gate, verbatim "[answer]"   **Date:** [date]`

When the developer closes the log later, write the status line then, at the end of the log.

**How to write a slot.**

- Write a gate slot only when the developer's answer passes the gate.
- Never write a placeholder in a slot. PENDING, a dash, an empty value, and the template's bracket
  text are placeholders. Until the developer answers, the slot line does not exist.
- Write the slot once, at its own position in its artifact, even when later text already follows
  that position.
- Quote the answer verbatim. Give the developer's name, the gate, and the date of the answer.

A slot written before the answer says that the gate passed when it did not. PENDING is worse,
because in this protocol PENDING means promised work not done.

**A gate slot is not a correction.** A gate slot is the exception to append-only history.
`references/sections.md` states that history and its scope. A gate is a hold that waits for the
developer's go-ahead. The slot completes the gate. It does not correct, adjust, or replace a record.

**An answer that does not pass the gate.** A correction, a challenge, or a question sends the run
back into the phase. Write that answer at the end of the log as a dated blockquote that quotes it
verbatim, and leave the slot unwritten. At the Phase 5 gate, that blockquote waits for the next
section's heading, as the Phase 5 rule above says. An answer that corrects the artifact and also passes the
gate goes in the slot whole. A review-response gate after a PR round has no slot. Its answer goes in
a dated blockquote the same way.

**A gate with no developer at it.** A one-shot run writes its gate confirmation out, as *Your stance
inside the protocol* says, but that confirmation is not the developer's answer. Write it as a dated
blockquote that names the run as its author, and leave the slot unwritten. An answer that the
developer gave before the gate, for example in the filled prompt, passes the gate. The slot quotes
that answer and names where the developer gave it.
