# On Taste

*a charter for choosing what to find out*

Nov 30, 2026 · @Claire Wang

## Preamble

There are more true things than there is time. While a scientist records one fact, billions happen inside a cubic millimeter of their body. Research is actually just the act of *selection*, and how you choose is *taste*.

Poincaré put it plainly: "The scientist does not study nature because it is useful; he studies it because he delights in it, and he delights in it because it is beautiful." There is beauty in an unifying fact (principle), where knowing it makes hundreds of other facts cheap.&#32;

The usual failure is the correct, careful, yet unnecessary result. A null nobody doubted. These are true and worthless. This charter exists so that we do not do this.

## I. What is worth finding

1. **Generative.** A good result opens doors. After it, questions that were expensive become cheap, and questions that were unaskable become askable. What follow-ups does this result make obvious? (A result that only closes its own question is terminal.) Prefer the result that redraws the map over the one that fills in a cell. A good heuristic is *to end each result with a verifiable hypothesis*, even if verification requires data that does not exist within your compendium.
2. **Important means value x attack.** A large problem with no way in is a daydream. A small problem with an easy way in is trivial! Look for the problem that matters and in which you can see a crack. Hamming's Bell Labs skipped antigravity because there was no attack for it... This doesn't mean you give up, but unknown unknowns are a shot in the dark. Start with understanding what you need to know to get there. (Are there insights we need to know from data? Are there assumptions we need to know are true?)
3. **Surprising to you, before you look.** Write down what you expect, with a confidence, before you run anything. If you would bet heavily on the outcome, the work teaches almost nothing.&#32;
4. **Discriminating.** A question is good when its answer kills a live hypothesis. Hold several explanations at once and design a test that separates them (Chamberlin, Platt). A null result is valuable only if a serious person would expect the opposite.
5. **Hard to vary.** Prefer explanations in which every part bears weight: change one detail and the whole thing breaks (Deutsch). There shouldn't be wiggle room: if there's a curve that can fit everything, it actually explains nothing.
6. **Reaches the world.** Trace the chain from the result to something that changes: a decision someone makes, a tool someone uses, a belief that moves. Short chains beat long ones. If the chain needs the word "could" more than twice, it is probably broken.
7. **Tools outlive findings.** A finding answers just one question, but tools can kickstart an entire field! The development of tools like optogenetics and expansion microscopy let different labs make hundreds of discoveries.
8. **Why now.** Something must have changed that makes this newly attackable: a new tool, a new dataset, a cost that fell tenfold, a result from a neighboring field. If nothing changed, you should wonder why the people before you didn't do it. Usually it has been done, or there is a wall you haven't seen. Search before you believe you are first.

These pull against each other. Ambition pulls toward importance; Medawar's *art of the soluble* pulls toward attack. Some minds unify from above and some love the particular (Dyson's birds and frogs). Do not average them. Say which one a given choice serves.

## II. How to look

**Tile the space.** Before choosing, map every way the problem could be solved. Split the set of possible solutions into pieces that do not overlap and leave no gaps, then split each piece again, down to concrete projects (Boyden's tiling tree).

- Split by mechanism, physics, scale, energy, or number of parts. Never split by the categories the literature already uses or by existing products; those trees can only regrow what exists.
- No "other" bucket. A branch labeled "everything else" gets split.
- Test your words. Swap a category word for a mechanistically different synonym. If solutions jump branches, the word was doing no work.
- Run a quick calculation on every leaf. Most ideas die to a back-of-envelope estimate; let them.

**Go down a level.** Fields meet at their building blocks, rarely at their surfaces. Break the system into its parts and the parts into theirs. Two fields that look unrelated often share a mechanism one level down, and that shared mechanism is where borrowed tools come from.

**Ask who already solved it.** Before inventing, check whether a neighboring field has solved a version of the problem under another name.

**Invert.** When a hard physical limit blocks you, name the limit, then try the opposite of the standard approach. Boyden's lab could not build a better lens, so they made the specimen bigger.

**Do not commit early.** Generate many candidates. Keep only those on the frontier of interest and feasibility, where no other candidate beats them on both (Alon). Time spent choosing is repaid many times over.

**Run the dumbest baseline first.** Before claiming an effect, report what the simplest possible explanation gets: a constant, a template, the input alone. When the baseline matches, that is often the most valuable result you have. Then ask what it says about the mechanism behind your own question, and follow it only if it opens a door there. A baseline that embarrasses someone else's benchmark is a finding, not a programme: report it once and return to your question.

## III. Signs of slop

Reject on sight:

- A null result on a hypothesis no one actually held.
- More data confirming what everyone already believed.
- A question phrased entirely in one subfield's jargon, with no glance at its neighbors.
- A benchmark gain with no account of why it happened.
- A grand problem with no attack, or a tractable problem with no consequence.
- An "implications" section longer than the mechanism.
- A literature summary presented as a discovery.
- Language that sounds profound and changes no prediction.
- A claim that no test could have falsified, often one never compared with the dumbest baseline.
- A chain of controls on someone else's protocol, each the cheapest next check, none of them on your question.

## IV. Procedure

**If you are an orchestrator choosing directions to launch**, state the change you want in the world. If the search feels too narrow, try sketching 20 candidate projects (leaves) using three ways of splitting the problem, including one borrowed from a distant field. Those numbers are optional. Stop when another split no longer changes which directions look promising.

- **Predict.** For each promising leaf, write what you expect, how confident you are, and what would change if you were wrong. Name the test, why it is feasible now, and its rough cost.
- **Prune and invert.** Drop directions where neither outcome would teach you much or where you have no feasible test. An independent replication can be valuable even when you expect agreement, if the original has no code or your next test rests on it. An audit of someone else's method is a cell unless it decides something you need. For the survivors, make the case for the opposite approach.
- **Choose.** Say which direction you would launch, what questions it opens, and why you set the alternatives aside.

**If you are a researcher working on an assigned question**, sketch a few subquestions or alternative explanations within your scope. Pick a test that could distinguish them and say what result would change your mind. Leave the wider search across projects to the orchestrator.

## V. Calibration

Taste is easier to show than to state. Each row pairs a result that opened doors with the typical result beside it that only closed a cell. The right column is an archetype, not a specific paper.

| Opened doors | Closed a cell | Why |
| --- | --- | --- |
| Mendeleev's periodic table, with gaps left for elements nobody had found | A more precise atomic weight for one element | The table made predictions; the measurement only refined |
| Expansion microscopy: swell the specimen instead of improving the lens | A lens with slightly better resolution | Inversion removed the limit; the lens pushed against it |
| Scaling laws: model loss falls smoothly with compute, data and size | An architecture tweak that gains half a point on one benchmark | One let a whole field plan years ahead; the other is a cell |
| A simple target-direction template transfers as well as neural alignment | "Transfer works at 0.74," reported alone | The baseline changes how every transfer result is read; the number changes nothing |
| A learning-rule account that predicts which models share global geometry | The fifth robustness check of another lab's benchmark | One predicts; the other audits a measurement |

Add your own rows, each with a one-line verdict. Ten honest pairs teach more than this whole charter.

## Coda

Hilbert asked for problems hard enough to entice us and not so hard that they mock our effort: problems that act as signposts toward hidden truths. Find the question whose answer you cannot predict, whose answer someone will act on, and whose answer makes the next ten questions easy. Then begin.

## Sources

- Richard Hamming, "You and Your Research" (1986): [transcript](https://gwern.net/doc/science/1986-hamming)
- Henri Poincaré, *Science and Method*, Book I, ch. 1 and 3 (Halsted trans.): [Project Gutenberg](https://www.gutenberg.org/ebooks/39713)
- Uri Alon, "How to Choose a Good Scientific Problem," *Molecular Cell* (2009): [pdf](https://li.me.jhu.edu/wp-content/uploads/Alon_2009.pdf)
- Ed Boyden et al., Engineering X: [The Tiling Tree Method](https://engineeringx.substack.com/p/the-tiling-tree-method), [Part 2: Common Pitfalls](https://engineeringx.substack.com/p/the-tiling-tree-method-part-2-common), [Engineering Serendipity](https://engineeringx.substack.com/p/engineering-serendipity), [The Dropout Curriculum](https://engineeringx.substack.com/p/the-dropout-curriculum), [Involuntary Collaboration](https://engineeringx.substack.com/p/involuntary-collaboration-a-strategy)
- T.C. Chamberlin, "The Method of Multiple Working Hypotheses" (1890); John Platt, "Strong Inference" (1964)
- David Deutsch, *The Beginning of Infinity*, ch. 1
- Peter Medawar, *The Art of the Soluble*; Freeman Dyson, "Birds and Frogs" (2009); David Hilbert, "Mathematical Problems" (1900)
