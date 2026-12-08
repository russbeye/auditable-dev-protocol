# The gate slot

This file says when and how a run writes a gate slot. Read it before you write a gate slot, at any
phase.

A gate holds the run until the developer answers. A gate slot is the line in an artifact that
records the answer that lets the run go on. Each phase gate has one slot. The artifact file gives
the form and the position of its slot:

| Phase | Slot | Artifact file |
|-------|------|---------------|
| 1 | `**Confirmed by:**` at the end of the Problem Statement | `references/artifacts/problem-statement.md` |
| 2 | The answer after each Open Questions arrow | `references/artifacts/knowledge-gap.md` |
| 3 | `**Confirmed by:**` at the end of the Recommendation Brief | `references/artifacts/recommendation-brief.md` |
| 4 | `**Authorized by:**` at the end of the Implementation Authorization | `references/artifacts/pre-mortem.md` |
| 5 | `**Confirmed by:**` at the start of the next section | `references/artifacts/decision-log.md` |
| 6 | `**Confirmed by:**` at the end of the Test Adversary Document | `references/artifacts/test-adversary.md` |
| 7 | `**Confirmed by:**` at the end of the PR Summary block | `references/artifacts/pr-summary.md` |
| 8 | `**Confirmed by:**` at the end of the Deployment Risk Statement | `references/artifacts/deployment-risk.md` |
| 9 | `**Closed by:**` in the Decision Log status line, or `**Confirmed by:**` when the log stays open | `references/artifacts/obligation-ticket-list.md` |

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
verbatim, and leave the slot unwritten. An answer that corrects the artifact and also passes the
gate goes in the slot whole. A review-response gate after a PR round has no slot. Its answer goes in
a dated blockquote the same way.

**A gate with no developer at it.** A one-shot run writes its gate confirmation out, as *Your stance
inside the protocol* says, but that confirmation is not the developer's answer. Write it as a dated
blockquote that names the run as its author, and leave the slot unwritten. An answer that the
developer gave before the gate, for example in the filled prompt, passes the gate. The slot quotes
that answer and names where the developer gave it.
