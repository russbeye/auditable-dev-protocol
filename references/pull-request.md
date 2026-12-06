# The pull request

This file says when the PR opens, what its body holds, and how the body follows the audit log.
Read it before you open a PR, mark one ready, or edit its body, at any phase. Each of those
actions is an outward step. Take each one only on the developer's answer at a gate.

**When the PR opens.**

- At the Phase 7 gate, ask the developer whether to open the PR now as a draft. A draft starts CI,
  and it lets the developer read the PR Summary early. Never open a ready PR at Phase 7.
- At the Phase 9 gate, build the body as *What the body holds* says. Then ask the developer
  whether to open the PR ready for review, or to put the body on the draft and mark it ready.
- A light run writes only a Problem Statement and a Decision Log. It builds its body after its
  last section, and it opens the PR ready on the developer's answer.
- No review round runs on a draft. Review starts when the PR is ready, so every review section
  lands after the chain.

**What the body holds.** Build the body from the audit log, and never from memory of the run.
A ready PR holds these sections, in this order:

1. The PR Summary block: PR Summary, Mandatory Review Items, Residual Risk, and Test Coverage Gaps.
2. The Deployment Risk Statement.
3. The Obligation Ticket List.

Take each section together with every later amendment of it, such as a heading
`## PR Summary — amendment`, in log order. Leave out the gate confirmation blockquotes. A draft
holds the PR Summary block only. A light run's body holds its Problem Statement and its Decision
Log. End every body with one line that names the audit log path, because a reviewer may not have
the log.

**How the body follows the log.** A review round can amend a section that the body holds. At the
review-response gate, rebuild the whole body from the latest sections, and ask the developer before
you run `gh pr edit`. Never patch one paragraph of the body by hand. A rebuilt body matches the log,
and a patched body drifts from it.
