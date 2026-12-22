# companion-module-bitfocusas-buttons

Use [Bitfocus Companion](https://bitfocus.io/companion) as a third-party surface for [Bitfocus Buttons](https://bitfocus.io/buttons).

See [HELP.md](./companion/HELP.md) and [LICENSE](./LICENSE).

This is an independent implementation of the public Buttons third-party surface protocol (v1). It was written from the published protocol documentation and JSON schema. It does not use or derive from Buttons source code.

## Development

- `yarn` installs dependencies
- `yarn build` builds once; `yarn dev` rebuilds on change
- `yarn test` runs the unit tests. These include the golden vector from the protocol documentation and an end-to-end handshake against a mock server.
- `yarn lint` lints the code
