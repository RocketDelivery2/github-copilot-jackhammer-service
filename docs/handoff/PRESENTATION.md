# Jackhammer — presentation overview

## One sentence

Jackhammer is designed to make AI-assisted software engineering more repeatable and accountable by coordinating engineering roles and requiring evidence before work moves forward.

## Presentation

Imagine a software engineering team with a technical lead, developers, quality assurance engineers and independent reviewers. Jackhammer is intended to coordinate the equivalent AI-assisted workflow. A Commander plans the work, an implementation role proposes a candidate, QA evaluates it with deterministic tests, and a reviewer challenges the results. The Commander can request corrections or stop; important release decisions remain subject to operator authorization.

The goal is not to trust an AI's claim that a task is complete. The goal is to retain enough evidence to evaluate what actually happened, which source was tested and whether a result meets its acceptance requirements.

The offline foundations have been developed and tested. Native Windows runtime and production security qualification remain outstanding. Current demonstrations use simulated agent roles, not unrestricted live automation.

## Frequently asked questions

**Is Jackhammer a new AI model?** No. It is software intended to coordinate approved tools and engineering roles.

**Can it run a software engineering department autonomously today?** No. The current evidence supports offline development and mock demonstrations. Live operation remains disabled.

**What is the long-term goal?** Reliable and auditable AI-assisted engineering with bounded execution, independent review and human authorization.
