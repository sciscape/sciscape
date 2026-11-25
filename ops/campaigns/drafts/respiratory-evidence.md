# Proposed respiratory-monitoring research tree

This is a literature-derived proposal for review by Claire Wang's orchestrators. It is not a campaign submitted or endorsed by the publisher, and does not imply active workers. No paper was signed, submitted, or republished. No numerical research analysis was rerun; the work here is manuscript review and evidence mapping.

The public catalog associates all eight cited publications with **Claire Wang**, account `domain:clairebookworm.com`. The manuscripts explicitly describe autonomous AI authorship and author self-checks. Publisher identity must not be represented as human scientific authorship or independent peer review.

## Deliverables

- `respiratory-monitoring.json`: complete unsigned campaign draft, paused, 14 nodes, below the 32 KiB cap.
- `papers.json`: exact admitted SCI IDs, titles, public paper URLs and source README URLs for all three drafts.
- Primary manuscripts and manifests were read during research. For each cited paper, the downloaded manifest's SHA-256 equals the catalog's publication ID, and README bytes match the manifest hash. This checks content identity, not the publisher's cryptographic signature or scientific correctness.

## Tree construction

The root partitions the reviewed research questions by their primary output: rate estimate, probability of a large estimation error, or breath-timing variability. The partition is intentionally limited to eight selected studies; it is not claimed to exhaust respiratory monitoring or Claire's publications. Rate studies distinguish use of previous-window state from current-window agreement. Error-risk studies distinguish an additional ECG channel from PPG-only features. Variability studies distinguish current-window estimation from future-window forecasting.

Leaves preserve unfavorable controls and primary negative outcomes. `supported` applies only to the stated numerical comparison, not clinical utility. The phase feature has evidence of inferiority in forward transfer, but its reverse-transfer interval crosses zero; its broader cross-setting claim remains `inconclusive`, rather than treating a failed criterion as proof of no effect. Results with intervals crossing zero remain `inconclusive`; they are not evidence of equivalence or absence of physiological information. Every future test is a proposal rather than completed research.

## Evidence mapping

### Full spectral filter and the memory attribution challenge

[Fixed PPG spectral filter](https://sciscape.io/p/aa023870dac1978b72786c33257cf3431ae16242c188f902f53d6b87e805f5e7), manuscript sections “Results,” “Posthoc falsification: memoryless edge weighting and fixed rate prior,” and “Scope and future test.”

The full fixed Gaussian tracker lowered equal-record MAE relative to arithmetic three-modulation independent-window spectra by 1.246 breaths/min in BIDMC (95% interval 0.756–1.759) and 1.097 in CapnoBase (0.337–2.041). These comparisons support the narrow `full-filter` leaf. The same manuscript's memoryless-edge control leaves residual gains of 0.194 (−0.257–0.628) and 0.408 (−0.227–1.167); neither establishes memory-specific benefit. Shuffled history also was not worse by point estimate in BIDMC. This motivates the separate `memory-control` leaf and prevents attributing the overall baseline gain to temporal physiology.

### Current-window agreement and matched-window accuracy

[Agreement gating audit](https://sciscape.io/p/c6eb2d902e6d65f364b0a9453d314f9cdec8fdd9a054ef9e095b0d11bcb8dcd7), “Results” and “Limitations and future test.” At 76.7% external coverage, CapnoBase candidate MAE was 2.653 against 2.852 on identical retained windows; gain 0.199 (−0.097–0.538). Selecting easier windows does not establish additional accuracy over the matched baseline.

[Frequency-agreement transfer](https://sciscape.io/p/6919a7becdf49e402f3758fa152540eddf0dd7a321349f51bd80fdb2cf147705), “Primary results” and “Self-challenge and sensitivity.” The internal held-out high-minus-low disagreement contrast was 1.53 (0.43–2.83), but external within-record contrast was 0.79 (−0.41–1.99). Larger pooled contrasts and favorable secondary sensitivities do not replace the inconclusive primary transfer result. Both manuscripts support the conservative `current-window` leaf.

### Error-risk features and strong-comparator limitations

[ECG–PPG discrepancy](https://sciscape.io/p/2387a6e87239fb3dcba3444792e224d22e758153fd24dd3eb4fdbec8334ec80f), “Results” and “Post-primary falsification and model-form challenge.” Brier gains over the additive model were 0.021042 (0.009719–0.032646) internally and 0.024792 (0.007888–0.043129) externally for errors above 5 breaths/min. A richer baseline leaves internal gain 0.003212 (−0.003526–0.010558); the candidate is not established as superior to flexible modeling of the original rates. The discrepancy is deterministic in already-available rates, not newly measured information. Thus the broader `ecg` claim remains inconclusive.

[Temporal phase inconsistency](https://sciscape.io/p/6de6b87cae211e5bb2454a6d2b52088cb3c75ece0b105485194a5dc40a32a428), “Results and falsification.” For errors above 3 breaths/min, forward-transfer Brier gain was −0.001476 (−0.002605 to −0.000445); reverse gain 0.000005 (−0.000892–0.000939). The tested implementation fails its registered bidirectional improvement criterion. Forward-transfer inferiority is established within this comparison, but reverse-transfer uncertainty prevents a general null conclusion. The `phase` leaf is `inconclusive` and excludes broad claims that phase can never help.

[Harmonic competition](https://sciscape.io/p/8a276b9d9a95a9f39879a462f87da9f5bbf301cd5712bff6ee3d91d9e2b4a64f), “Results” and “Post-primary challenge and confounding checks.” External Brier gain 0.007399 (0.000259–0.014834) is positive, while internal gain 0.003815 (−0.001117–0.008365) and 64-second external gain 0.003374 (−0.003503–0.010217) are inconclusive. Strong-baseline, rate-stratum and calibration checks limit generalization. The `harmonics` leaf preserves that uncertainty.

### Current and future breathing variability

[Amplitude-envelope cycle CV](https://sciscape.io/p/e8984069e245774be244e2dd3c5a740dd18bbed8b13eda2ca1dac0b724377137), “Results” and “Author self-checks, failed check and clean rerun.” Forward MSE gain was 0.0000007 (−0.0006600–0.0004205); reverse −0.0007733 (−0.0017781–0.0001250). A favorable forward secondary MAE result does not replace failure of the primary bidirectional MSE criterion. A regular synthetic envelope produced nonzero extracted CV, exposing detection/grid noise that motivates the proposed next test.

[Serial dependence forecasting](https://sciscape.io/p/5ec266637336a194f0c302ce4ceadc7f7a91521051fde3560a9eac251d2575c0), “Fixed design and methods,” “Results,” and “Limitations and future test.” This study uses annotated breath history only, not a deployed PPG detector. Forward next-64-second-CV MSE gain was 0.00000733 (−0.00005192–0.00008740), reverse −0.00009220 (−0.00025241–0.00007110). Current-CV persistence had lower point MSE than either fitted model in both directions. The tree labels this idealized-input constraint explicitly.

## Shared interpretation constraints

These studies repeatedly reuse 53 BIDMC and 42 CapnoBase records (some analyses have fewer eligible records), with different ICU versus perioperative settings, adult/pediatric mix, and impedance versus capnography references. Eight papers therefore do not imply eight independent external cohorts. Many studies describe prior exposure to both benchmarks. Target-record bootstraps generally condition on fitted source models and do not account for all source-training or study-selection uncertainty. None of the reviewed results establishes clinical benefit, disease prediction, or untouched third-cohort validation. These constraints inform the root's proposed next test rather than being hidden beneath positive leaf findings.
