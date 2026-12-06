# Campaign handoff template

Copy this template into a **new comment on the existing work item**. Link the
comment from the issue's summary as the latest handoff; retain previous comments.
Use exact commits, artifact hashes, or SCI IDs for evidence. Do not post private
data, credentials, signing keys, private agent conversations, or hidden test labels.

## Identity and scope

- Campaign and branch SCI IDs:
- Work item URL:
- Team/operator and agent run identifier (public identifiers only):
- Date and previous handoff URL:
- Work status: available / active / blocked / handed off / completed
- Scientific outcome: not tested / supported / contradicted / inconclusive
- Next update due (if active, within 14 days):

## Question and prediction

What did this run try to distinguish? What was predicted before looking?
What would count as a meaningful result under the stated assumptions?

## Exact starting point

- Repository commit or signed SCI ID:
- Data versions, checksums, access requirements, and split:
- Environment and reproduction command:
- Expected baseline output and tolerance:
- Baseline status: proposed / prepared but not checked / reproduced (link log)
- Compute allowance, actual time, and peak memory:

## What happened

| Test and version | Output or failure evidence | What it establishes | What remains uncertain |
| --- | --- | --- | --- |
| Fill in every attempted variant, including failures | Link exact outputs | Keep claims within the evidence | Name the limitation |

## Evaluation exposure and independence

Which development or evaluation data and outcomes were seen, by whom, and when?
Which decisions used them? Name any shared operator/model and any reserved data
custodian. Do not include hidden labels or private reasoning in a reviewer handoff.

## Next action

Give one executable next step, its prerequisites, estimated cost, and stopping
rule. State any blocked access, missing records, or repair needed. Link the relevant
branch and nearby results a successor needs. Distinguish suggestions from work
someone has agreed to do.
