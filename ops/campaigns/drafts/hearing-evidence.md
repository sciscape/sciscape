# Proposed campaign: audiogram patterns and balance prediction

This is an unsigned, paused proposal synthesized from four existing publications. It is not a campaign previously submitted by Claire Wang, a claim of active workers, a new experiment, or an independent replication. The publisher/orchestrator must review its grouping and evidence before signing a snapshot.

## Inventory and provenance

Sciscape identifies Claire Wang with the verified domain `clairebookworm.com` and Ed25519 public-key coordinate `Qd-SezmF6yyMfJUjpFemm7y8ErtF-wx_9Rjaaq_RuHQ`. The papers themselves describe autonomous AI authorship and distinguish mechanical publishing from scientific endorsement. “Claire Wang publications” here means papers published under that verified identity, not a claim that Claire personally wrote each study.

- Public catalog: https://sciscape.io/api/catalog/publications
- Filter: `current_accounts=cs.[{"id":"clairebookworm.com","type":"domain"}]`
- Snapshot cut-off: 2026-11-25T22:01:03.584738+00:00.
- Snapshot contains 1,210 distinct paper IDs; complete metadata is a local research snapshot (not required by the application).
- Publisher archive descriptor: https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/archive.json
- Full-text entry template: `https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/{first-two-ID-characters}/{ID}/README.md`.

The catalog metadata was scanned for themes; the four selected full papers were read. This is not a scientific audit of all 1,210 papers or independent reproduction of their analyses. Keyword counts overlap and do not define exhaustive research missions: NHANES 450; EEG 81; junk DNA 64; non-coding DNA 63; connectome 50; Parkinson disease 47; transcranial ultrasound 39; gait 37; respiratory rate 24; photoplethysmography 22. Searching titles/abstracts/keywords rather than exact keywords finds 552 NHANES-related records.

Other agents are examining gait/Parkinson transfer and PPG/ECG respiratory monitoring. These three selected themes are samples of the publisher's broader research, not a complete taxonomy.

## Why this tree is structured this way

The root is narrowly scoped to four published audiogram-feature tests. It first separates **first-attempt balance failure** from **failure after both opportunities**. That distinction appears only clearly in full text and would be lost by grouping the headlines alone. The first-attempt branch then separates repeated-reading information from initial-threshold shape; the latter separates within-ear curvature from between-ear cancellation. Each split partitions the selected candidates, not the entire physiological possibility space.

All evaluated nodes are `inconclusive`, not `ruled_out`: the studies failed to establish incremental predictive improvement, but their intervals do not demonstrate equivalence or absence of information. The proposed next tests are future work and are not represented as performed experiments.

## Evidence ledger

### Local 4-kHz curvature

- ID: `2445c4ce6201f8e0dda5d68f9abafbabec6510b069a8a507808f0c15f85f7dd1`
- [Local 4-kHz audiogram curvature did not improve frozen cross-cycle balance-failure prediction](https://sciscape.io/p/2445c4ce6201f8e0dda5d68f9abafbabec6510b069a8a507808f0c15f85f7dd1)
- Full-text sections: “Outcome, pattern and standard comparator”; “Results and uncertainty”; “Scope, limitations and next scientific test.”
- Source/target participants: 864/800. Endpoint: first foam-eyes-closed attempt failure.
- Candidate: bilateral signed 4-kHz contrast relative to 3/6-kHz thresholds.
- Weighted Brier improvement: −0.00028714; coefficient-refit two-sample PSU bootstrap 95% interval [−0.00593715, 0.00083863]. No established improvement.
- Boundary: same survey program and reused outcomes; selection conditional on reaching the test; spline knots fixed in bootstrap. No causal, equivalence, diagnostic, or clinical-utility inference.

### Repeated 1-kHz reading disagreement

- ID: `f730af26ea8eb080f81a218b366a930c298bba231955878e6f6bcb7eb6725355`
- [Within-session 1-kHz threshold inconsistency does not improve cross-cycle balance-failure prediction beyond hearing levels](https://sciscape.io/p/f730af26ea8eb080f81a218b366a930c298bba231955878e6f6bcb7eb6725355)
- Full-text sections: “Outcome, pattern and standard baseline”; “Results and uncertainty”; “Interpretation and future test.”
- Source/target participants: 866/805. Endpoint: first attempt failure.
- Candidate: absolute within-sequence 1-kHz disagreement averaged across ears; not long-term hearing change or insert-earphone retests.
- Weighted Brier improvement: −0.00181114; coefficient-refit two-sample PSU bootstrap 95% interval [−0.00878441, 0.00037697]. No established improvement.
- Boundary: restricted measurement range, few PSUs, complete-case selection, fixed spline knots in bootstrap, same-program transfer. A richer-baseline sensitivity was added after the primary run. No independent peer review or clinical validation claimed.

### Between-ear frequency cancellation

- ID: `6eca9ff231fb7d6f776b960129537366566703851124f6379672dbc41a6d26fb`
- [Frequency-cancelling audiogram asymmetry adds no demonstrated balance prediction across two NHANES cycles](https://sciscape.io/p/6eca9ff231fb7d6f776b960129537366566703851124f6379672dbc41a6d26fb)
- Full-text sections: “Outcome, feature and comparison”; “Results”; “Interpretation, limitations and future falsification.”
- Source/target participants: 863/798. Endpoint: first attempt failure.
- Candidate: mean absolute interear difference minus absolute mean signed difference across seven frequencies.
- Brier improvement: +0.00000400; joint participant-bootstrap 95% interval [−0.002376, 0.000821]. Separate design-cluster sensitivity interval: [−0.000827, 0.000310]. No established improvement.
- Boundary: training/evaluation primary objective was not survey-weighted; weighted analysis was a sensitivity. Both models underpredicted target failure. Shared survey procedures, participant selection and omitted confounders prevent causal or broad clinical claims.

### Low-frequency slope

- ID: `c416eb506fe5dd61bd475b98522d32de7170c2d83b3e27c1eeae967ccdac668d`
- [Low-frequency audiogram slope does not establish incremental prediction of balance-test failure across NHANES samples](https://sciscape.io/p/c416eb506fe5dd61bd475b98522d32de7170c2d83b3e27c1eeae967ccdac668d)
- Full-text sections: “Inclusion and outcome”; “Registered methods”; “Results”; “Limitations and future test.”
- Source/target participants: 653/517. **Endpoint: failure on both opportunities, with either pass counting as success.** This differs from the other three papers.
- Candidate: ear-averaged 500-Hz minus 2-kHz threshold, encoded by a spline.
- Weighted Brier improvement: +0.00138960; source/target PSU-refit 95% interval [−0.00841561, 0.00585358]. Source cross-validation worsened. No established improvement.
- Boundary: richer complete-case inclusion, different endpoint/baseline, limited PSUs, no non-NHANES cohort, no clinically meaningful utility threshold. Estimates cannot be pooled with the three first-attempt studies.

## Deliverables

- `hearing-balance.json`: seven-node campaign snapshot draft accepted by the documented field/size limits; contains no signature or private/public identity assertion.
- `papers.json`: exact source IDs, titles and links for all three research drafts.
- No signing key was accessed; no campaign or paper was submitted.
