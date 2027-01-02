---
name: verify
description: Check in the running product that a feature works, with pictures as evidence. Use after changing something that a person can see or do, before saying that it works, or when asked to verify, smoke-test or show a change.
---

# Verify a change in the running product

Tests say that the code does what the tests say. This shows that the product does what a person expects.

1. **Find the feature** in `docs/development/feature-map.md`: its path, what to do, what must be seen, and the step that does it. A new feature gets a row first.
2. **Run its step**, or nothing for the smoke flow (sign in, start a session, answer an approval, reload, end):

   ```sh
   scripts/verify.sh              # first-seconds chat
   scripts/verify.sh connectors   # the step of the feature
   ```

   It builds the offline stack in a project of its own, without ports and accounts, and removes it again. It takes several minutes and about 4 GB of memory. When the computer is busy, push the branch instead: CI runs the same steps and keeps the pictures for 7 days (`gh run download <run id> -n browser-1`).
3. **Look at the pictures** it names. Nothing compares them, so a page that looks wrong and breaks no rule passes. Look at both themes and at the narrow page when the layout changed.
4. **No step for it?** Start the stack (`podman compose up -d --build`), do what the row says in a browser, and take a picture. Then add a step to `e2e/gallery/walk-through.mjs`, or a scenario to `e2e/src/scenarios/` when it is a rule of the API.
5. **Report**: the commit, the steps, the lines under `seen:`, the pictures you looked at, and what you did not check. The offline stack has a scripted harness and the local provider, so it says nothing about real harnesses or providers (`docs/development/testing.md`, "What never runs in CI").

Rules:

- Something that fails is a finding. Do not run it again until it passes, and do not add a wait: find the cause.
- After three rounds of fixes that failed, stop and hand over to the owner with what you know.
- Never run hosted checks while a deployment is running, and never start a live test without being asked: they cost money.
- Nothing private in a report that goes into the repository: no hosts, people or IDs.
