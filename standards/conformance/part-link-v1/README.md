# Parts link migration fixtures v1

38 data-only cases in `suite.json`: `{ id, hash, search, expected, note }`.
`expected: null` means no usable link. Otherwise it is a local proto-4 part ID,
validated parameter overrides and material slot overrides, not arbitrary peer state.

The syntax follows the reviewed proto-3 ST-01/06 reader; source SHA and hashes are
in `provenance.json`. No peer URL API was executed, no source code copied here.
Do not confuse the material API replay in the adjacent kit with URL adoption.

Run from repository root:

```sh
npx vitest run src/interop/__tests__/partLink.test.ts src/utils/__tests__/urlState.test.ts
npm run test:browser
```

Tests also generate budget stress inputs, check dependent form validation and
round-trip all local catalog default configurations. Production browser checks use
real hashchange and Back/Forward events, copy/reload and invalid-link recovery.

[Contract, precedence and remaining migration](../../../docs/labs/URL-STATE.md).
The local query writer is retained. No inferred material/alloy aliases, native
part JSON import, camera state, workspace import or cross-app visual parity.
