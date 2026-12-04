# Material v1 stage conformance kit

See [the shared guide and findings](../../../docs/labs/MATERIAL-CONFORMANCE.md).

- `suite.json`: 40 source-independent input cases, explicit stage expectations.
- `parts3-zinc.json`: actual pinned proto-3 exporter output, regenerated in peer replay.
- `provenance.json`: repository/revision/file hashes and exact peer dependency.
- `observed-proto3.json`: recorded CPU observations; six known API/semantics differences
  are deliberately visible, not a universal compatibility certificate.
- `LICENSE.proto3`: attribution for source-derived schema and zinc fixture, MIT Ulyanique.

`npm run standards:material` runs schema/archive4/native4 offline. Peer code only runs
with explicit `--peer-dir` after provenance/dependency verification. `npm test` checks
local stage expectations and the recorded report's binding to suite/schema/parser hashes.
No peer source tree, binary, installed dependency or screenshots are vendored here.
