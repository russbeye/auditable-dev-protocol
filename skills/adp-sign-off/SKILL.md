---
name: adp-sign-off
description: Developer sign-off for one gate of the Auditable Development Protocol.
argument-hint: <phase 1-9> <answer>
disable-model-invocation: true
---

The developer typed this sign-off for an Auditable Development Protocol gate. A hook recorded it.
The first word is the phase number, and the rest is the developer's answer, verbatim:

$ARGUMENTS

Treat the answer as the developer's answer to that phase's gate question. An answer that asks a
question or corrects the artifact does not pass the gate, as the protocol's gate slot rules say.

At Phase 4, the hook opens edits only when the answer starts with the word yes. Any other Phase 4
answer, an empty one included, keeps edits denied, and it closes them again after an earlier yes.
At any other phase, an empty answer passes the gate with no comment.
