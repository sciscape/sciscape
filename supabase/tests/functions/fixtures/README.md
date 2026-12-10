# Edge Function test fixtures

Byte-exact copies from `sciscape/sci/protocol/test-vectors/0.1` (test-only keys and
PKI; never trust them outside tests):

| File | Source |
| --- | --- |
| `minimal-baseline.zip` | `publication/minimal-baseline/bundle.zip` |
| `pki/root.pem`, `pki/good.crl.pem` | `pki/` (test timestamp root and CRL, valid 2026-11-01 to 2026-12-01) |
| `timestamp/one.tsr` | `timestamp/timestamp-one/proofs.tsr` (covers the minimal-baseline signature) |
| `timestamp/wrong-imprint.tsr` | `timestamp/timestamp-wrong-imprint/proofs.tsr` |
| `timestamp/revocation.tsr` | `timestamp/timestamp-revocation/proofs.tsr` (covers `revocation.json.sig`) |
| `revocation.json`, `revocation.json.sig` | `revocation/revocation-valid/record.json{,.sig}` |

`freetsa-response.tsr` is a real FreeTSA response for SHA-256 of 64 bytes of
`0x01`, copied from `sciscape/sci/python/tests/data/` (obtained 2026-11-07).

`open-tsa-response.tsr` is a real Open TSA response for SHA-256 of the signature
in `minimal-baseline.zip` (obtained 2026-12-09 UTC).

The publisher key is derived from the public corpus seed
`SHA-256("SCI conformance fixtures: PUBLIC TEST KEY, NOT FOR PRODUCTION")`
(`sciscape/sci/protocol/test-vectors/tools/generate.py`).
