# Sciscape discovery rubric · v0.1

This rubric builds on Sciscape’s [On Taste](https://sciscape.io/taste).

**Give every result five independent scores from 0 to 4.** Ask what the finding would mean if true, within its stated limits. Record the reason for each score. Leave the choice of weights to the reader.

## How to judge a paper

1. Read the results, controls, tables, appendices and corrections. Look for interesting secondary observations, useful tools, informative failures and negative results. Give each distinct finding a stable ID within the paper.
2. Write exactly what was learned, relative to the closest comparison. Preserve scope, magnitude and uncertainty. A candidate stays a candidate. A correlation stays a correlation. A replication gets credit for the uncertainty it resolves. Judge the contribution the paper actually makes.
3. For each dimension pick the **highest level whose defining test is met**. Give one concrete reason tied to a passage or figure. For a borderline score, say what would earn the next level. The examples below are hypothetical illustrations.
4. Always give **five integer estimates from 0 to 4**. Use the material available and your own knowledge. If context is thin, give your best estimate, flag that dimension as low confidence and explain the uncertainty. Never substitute a default 0 or 2 for judgment. Confidence has no effect on rank.
5. Ignore author, institution, citation counts, votes, prose quality and other ratings. Aim for consistent standards across fields. No quotas. A paper can earn a 4 on one dimension and a 0 on another.

## 1. Consequence

**If the scoped result is true, whose belief, decision or practice changes, and by how much?** Write the before and after. A deep change within a small field can earn a 4.

| Score | Meaning | Example |
|---:|---|---|
| 0 | No identifiable belief or decision changes. | Reprinting a known table adds no information or independent check. |
| 1 | Updates one fact or case with little effect on interpretation. | Moves a city’s longest climb one block east. |
| 2 | Changes a meaningful conclusion or choice for a particular problem. | Shows that the preferred analysis gives the wrong answer on one survey. |
| 3 | Changes the standard interpretation or practice for a recurring problem in a community. | A bias affects the survey series used across a specialty, so researchers must revisit their estimates. |
| 4 | Settles a central question, overturns a foundational belief or changes a high-stakes practice at scale. | Resolves a long-standing dispute between the two leading theories of a phenomenon. |

**Boundary test.** A 3 needs a reason the change extends beyond the immediate case. A 4 needs an identifiable central question or major decision that the finding itself resolves. The importance of the general topic earns no points.

## 2. Surprise

**Before seeing the result, what would an informed specialist have predicted?** Compare the outcome with that expectation. Name the source of the expectation and label it documented or inferred.

| Score | Meaning | Example |
|---:|---|---|
| 0 | Effectively entailed by what was already known. | A deterministic rule gives the value obtained by direct substitution. |
| 1 | The favored outcome occurs at roughly the expected scale. | A repeat measurement falls near the established estimate. |
| 2 | A real toss-up is resolved, or the expected direction hides an unexpected magnitude. | Two credible explanations predict different winners and neither had a clear advantage. |
| 3 | A specific, defensible favorite loses or a quantitative prediction fails materially. | A frozen model predicts a large positive effect and the measured interval excludes that prediction. |
| 4 | The result overturns a strongly established expectation grounded in independent evidence or a well-tested theory. | A relationship supported across several independent surveys reverses under conditions where the theory says it must persist. |

**Boundary test.** A single failed forecast can earn 3. A 4 requires stronger prior support. A small p-value, an excited author or a judge unfamiliar with the field cannot establish surprise. When a forecast is unavailable, infer what a specialist would likely expect from the relevant mechanism, comparable cases or field knowledge. State the basis as an inference. Flag weak guesses as low confidence.

## 3. Leverage

**What can someone else now do that was previously impossible, expensive or hard to test?** Name the user, task and obstacle removed. Count concrete downstream uses.

| Score | Meaning | Example |
|---:|---|---|
| 0 | No identifiable further use beyond knowing the result. | A one-off record answers the exact question asked. |
| 1 | Enables one direct follow-up or check. | A proposed manuscript match tells a curator which two pieces to inspect. |
| 2 | Gives a useful shortcut, control or prediction for a bounded class of similar cases. | A rule lets curators screen other tables using the same notation. |
| 3 | Supplies a reusable capability across many investigations with a clear route to adoption. | An inexpensive control exposes a recurring benchmark shortcut across multiple collections. |
| 4 | Removes a binding constraint and opens a previously inaccessible class of investigations. | A new measurement principle makes an entire category of previously unobservable events measurable. |

**Boundary test.** For 3, identify multiple realistic uses or a repeated workflow and why the method transfers. For 4, name what was infeasible before. “More research is needed” earns no credit.

## 4. Insight

**What makes sense now that did not make sense before?** State the relationship, distinction or mechanism and what it explains. A beautiful proof can score as highly as an empirical finding.

| Score | Meaning | Example |
|---:|---|---|
| 0 | An isolated observation with no apparent structure. | Reports one failed match. |
| 1 | Identifies a repeated pattern or association. | Failures cluster among particular symbols. |
| 2 | Reveals a useful distinction, constraint or partial explanation. | Failures track character encoding more closely than visual similarity. |
| 3 | One idea or mechanism explains several observations or resolves a puzzle. | A preprocessing step removes a mark shared by several otherwise unrelated symbols. |
| 4 | A compact principle unifies apparently separate puzzles and yields a specific new prediction or deduction. | The same rule explains failures across scripts and predicts which unseen symbols will merge and which will survive. |

**Boundary test.** For 3, name the observations explained. For 4, also name the new testable implication. A descriptive pattern alone cannot establish a mechanism. A convincing explanation of a single puzzle can score high even with little practical use.

## 5. Wow factor

**With the best honest presentation, what would a curious nonspecialist remember and want to share tomorrow?** First draft a hook of at most 25 words and one demonstration, story, analogy or visual. Imagine an excellent explainer with the original evidence and no additional discoveries.

| Score | Meaning | Example |
|---:|---|---|
| 0 | Even with context, there is no distinct takeaway to remember. | A routine rerun produced the usual intermediate files. |
| 1 | The payoff is meaningful mainly to someone already invested in the technical problem. | A small correction changes the fourth decimal of a specialist’s reference value. |
| 2 | An outsider can appreciate the point after a short explanation. | A catalog’s numbering convention helps match fragments. |
| 3 | A vivid, self-contained reveal is easy to retell accurately the next day. | The longest continuous uphill line in a hilly city runs through a neighborhood that looks flat. |
| 4 | The reveal is so striking that people would want to demonstrate it, challenge a friend to guess or seek it out themselves. | Type “x = y” and “x ≠ y” into an affected tokenizer and watch both turn into the very same tokens. |

**Boundary test.** At 3, someone retells it. At 4, they want to show it or recreate the reveal. A story or proof can do this without a visual. Keep essential limitations in the pitch. If adding them kills the reveal, lower the score.

## Checks against double counting

- A decisive replication can have **high consequence and low surprise**.
- An unexpected curiosity can have **high surprise and low consequence**.
- A reusable measurement tool can have **high leverage and low insight**.
- A beautiful explanation of a unique event can have **high insight and low leverage**.
- A familiar mechanism with a startling demonstration can have **high wow and low expert surprise**.
