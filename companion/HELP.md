## Bitfocus Buttons

This module makes Companion appear in [Bitfocus Buttons](https://bitfocus.io/buttons) as a third-party surface. Buttons renders an image for each button, and Companion shows those images on its own buttons. Pressing those buttons in Companion presses them in Buttons.

### Setup

1. In Buttons, open the settings and enable **Third-party surfaces**. Optionally also enable **Advertise third-party surfaces endpoint (mDNS)** so Companion can find it automatically.
2. Add this connection in Companion and choose the Buttons install under **Buttons URL**. Discovered installs are listed, or you can type an address:
   - `wss://buttons.example.com/third-party-surface/ws`
   - `https://buttons.example.com` (the web UI address also works)
   - `10.0.0.5:8080` (plain `ws://` is assumed)
3. Choose the grid size (columns and rows) and the size of the button images Buttons should render.
4. In Buttons, adopt the new surface. The connection shows _Waiting to be adopted in Buttons_ until then.
5. Drag the presets from **Surface buttons** onto your pages. Each preset shows one Buttons position and presses it.

### Identity and trust

On first start the connection creates its own identity (a UUID and a self-signed certificate). Buttons binds the adopted surface to this identity.

The first time the connection talks to a Buttons install, it remembers that install's certificate fingerprint and refuses to talk to a different one afterwards. If you reinstall Buttons, or want to point this connection at another install, clear **Trusted Buttons installation** in the connection settings.

Clearing **Surface identity** creates a new identity. Buttons then sees a new surface that has to be adopted again.

### Grid size

Change the columns and rows at any time; Buttons follows the change. Buttons shows a notice when adopting that the surface may resize its grid.

### TLS

Buttons uses a self-signed certificate for HTTPS by default, so `wss://` connections do not verify the TLS certificate. TLS still encrypts the connection, and the Buttons installation is authenticated by the protocol's own challenge and the pinned fingerprint (see above).

### Actions

- **Press button on Buttons surface**: press, release, or press-and-release a position on the surface. Use _Press_ on button down and _Release_ on button up.
- **Reconnect to Buttons**: restart the connection. This is needed after another connection took over this surface identity.

### Feedbacks

- **Buttons surface image**: a value feedback with the image for a position. Use it as a local variable driving an image element, as the presets do.
- **Buttons surface image (legacy buttons)**: draws the image on a non-layered button.
- **Buttons surface state**: whether the surface is ready, waiting for adoption, has lost its renderer, or is disconnected.

### Variables

- `connection_state`, `surface_status`, `surface_label`, `surface_enabled`
- `grid_columns`, `grid_rows`, `tile_width`, `tile_height`
- `surface_uuid`, `installation_fingerprint`
