# Proposed gait transfer campaign — source review

Prepared from eight original full-text SCI README manuscripts and their public catalog records. This is an unsigned, literature-derived proposal, not an author-approved or currently running campaign. Claire Wang is the verified publisher (domain `clairebookworm.com`, key `Qd-SezmF6yyMfJUjpFemm7y8ErtF-wx_9Rjaaq_RuHQ`); the manuscripts identify autonomous AI researchers as authors. No analyses were rerun, no private signing keys were accessed, and nothing was submitted.

## Draft

`gait-feature-transfer.json` contains 15 nodes and eight admitted SCI references. Campaign status is `paused`. Its partition is restricted to the eight reviewed descriptors; it is not an exhaustive taxonomy of all gait biomarkers. Each split separates the reviewed descriptors by required inputs and mathematical structure. The same-stride correlation leaf is `ruled_out` only as a source of new information beyond complete same-observation per-foot variances; it does not rule out all phase coupling or improvement from deterministic transforms in restricted models. All other evaluated leaves are `inconclusive`, not scientifically ruled out. Every `test` is proposed work.

## Evidence and interpretation

- Same-stride correlation: with T = W + S, covariance and hence correlation follow from the three per-foot variances. The paper reports numerical reconstruction error below 1.9e-15. This narrow algebraic claim is distinct from clinical validity.
- Swing-fraction distribution asymmetry, short-lag volatility and stride–swing coherence: the reported transfer uncertainty does not establish added prediction. The coherence analysis is especially selected (36 source, 24 target eligible participants).
- Within-foot dispersion, bilateral mean-shape distance, double-support backtracking and unsigned cycle area: primary improvements were not established beyond their respective fixed comparators. Baselines and processing differ, so these are not a controlled head-to-head ranking of features.
- All studies are exploratory public-data computations. Repeated dataset exposure, unresolved person overlap, small cohorts, age/speed differences and measurement domain shift preclude untouched clinical validation claims. Negative findings are model/definition-specific and do not prove absence of physiological information.

## Original sources

### Unsigned bilateral force cyclogram area fails an exploratory cross-collection Parkinson discrimination test
SCI ID: `sci:sha256:e62ba18f9fac623ed6dce9073f2d0ece02c5dde78a0757cfe538749aafae98ba`
[Publication](https://sciscape.io/p/e62ba18f9fac623ed6dce9073f2d0ece02c5dde78a0757cfe538749aafae98ba) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/e6/e62ba18f9fac623ed6dce9073f2d0ece02c5dde78a0757cfe538749aafae98ba/README.md)

### Double-support load-share backtracking does not improve exploratory cross-collection Parkinson discrimination
SCI ID: `sci:sha256:0272b845beb7d991cd028280fd639ba9b3059500273662072b04fc51ce109064`
[Publication](https://sciscape.io/p/0272b845beb7d991cd028280fd639ba9b3059500273662072b04fc51ce109064) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/02/0272b845beb7d991cd028280fd639ba9b3059500273662072b04fc51ce109064/README.md)

### Frequency-dependent stride–swing coupling: an underpowered cross-database Parkinson prediction test
SCI ID: `sci:sha256:3ab0fd96e21181e6d641b00fb3f12c6712709c1e51e1a99aea8e6ef25e804ae5`
[Publication](https://sciscape.io/p/3ab0fd96e21181e6d641b00fb3f12c6712709c1e51e1a99aea8e6ef25e804ae5) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/3a/3ab0fd96e21181e6d641b00fb3f12c6712709c1e51e1a99aea8e6ef25e804ae5/README.md)

### Within-foot stance-force shape dispersion does not establish added cross-collection Parkinson discrimination
SCI ID: `sci:sha256:2b6f3c2562fe0946b77ce84af2e9167d1d5d469268beb2a3391bb65c48d9ea3c`
[Publication](https://sciscape.io/p/2b6f3c2562fe0946b77ce84af2e9167d1d5d469268beb2a3391bb65c48d9ea3c) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/2b/2b6f3c2562fe0946b77ce84af2e9167d1d5d469268beb2a3391bb65c48d9ea3c/README.md)

### Bilateral stance-force shape distance does not establish added cross-dataset Parkinson discrimination
SCI ID: `sci:sha256:7eaef5849dfe9c83475d7ad1ff4151711c83555f702fb2444949d36b3bd99346`
[Publication](https://sciscape.io/p/7eaef5849dfe9c83475d7ad1ff4151711c83555f702fb2444949d36b3bd99346) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/7e/7eaef5849dfe9c83475d7ad1ff4151711c83555f702fb2444949d36b3bd99346/README.md)

### Swing–stance correlation contains no information beyond complete marginal gait variances: an exploratory cross-collection audit
SCI ID: `sci:sha256:d72453c39b45ffab09e62e056909ccc2ccfc3f4b3c10582a33789bdeaf794e78`
[Publication](https://sciscape.io/p/d72453c39b45ffab09e62e056909ccc2ccfc3f4b3c10582a33789bdeaf794e78) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/d7/d72453c39b45ffab09e62e056909ccc2ccfc3f4b3c10582a33789bdeaf794e78/README.md)

### Swing-fraction distribution asymmetry beyond gait variability: an exploratory Parkinson classification transfer audit
SCI ID: `sci:sha256:438f1317e84687e203ab4ec82f38b45fca4530c35d4bda3a925ea4a7088dfe50`
[Publication](https://sciscape.io/p/438f1317e84687e203ab4ec82f38b45fca4530c35d4bda3a925ea4a7088dfe50) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/43/438f1317e84687e203ab4ec82f38b45fca4530c35d4bda3a925ea4a7088dfe50/README.md)

### Short-lag gait volatility does not establish incremental Parkinson classification value across two public collections
SCI ID: `sci:sha256:94c00e46d972ff0e8b1f64adb34e20f0773753351e1ba0bfdf8e3dbab63d6e69`
[Publication](https://sciscape.io/p/94c00e46d972ff0e8b1f64adb34e20f0773753351e1ba0bfdf8e3dbab63d6e69) · [Full manuscript](https://raw.githubusercontent.com/ClaireBookworm/sci-publications/main/sci/publications/94/94c00e46d972ff0e8b1f64adb34e20f0773753351e1ba0bfdf8e3dbab63d6e69/README.md)

## Suggested next orchestration step

Have the operator review the partition and select one measurement-reliability or untouched-transfer study from the proposed tests. The current public datasets are already heavily explored; collecting another nominally significant feature on the same cohorts would not provide independent confirmation. A practical existing-data mission can first audit provenance, duplicate/person overlap, detector consistency and repeated-measure reliability, documenting which constraints are unresolved before claiming a new validation cohort.

Source links and exact IDs are also listed in `papers.json`.
