# Developer install

How to build and run Keyln from source. To just use it, download the app instead (see the [README](../README.md)).

## Requirements

- A Mac with macOS 13 or later, signed in as a normal user (no `sudo`).
- Node.js 24 LTS (see `.node-version`) or 26, installed with Homebrew or another installer.
- Apple's Swift compiler: install the Xcode Command Line Tools (`xcode-select --install`). Check with `xcrun swiftc --version`.
- OpenSSL (`openssl version`).
- A control device with a modern browser (Edge, Chrome or Safari) on the **same private network** as the Mac.

## Install from source

### 1. Build

```sh
git clone <this repository> Keyln
cd Keyln
npm ci --ignore-scripts
npm run build
npm test
```

`npm test` uses fake adapters and temporary folders. It never opens apps, sends real keystrokes or runs your scripts.

### 2. Choose the address and create certificates

Keyln keeps its private data outside the repository. The default folder is `~/Library/Application Support/Keyln`. Find your Mac's private IPv4 address (System Settings → Network) and run:

```sh
npm run setup -- --address 192.168.1.20
```

Replace `192.168.1.20` with your Mac's address. Only loopback or a private address assigned to this Mac is accepted. Setup creates a **Keyln-only certificate authority (CA)** and a server certificate for that address. It does not change system trust or the firewall. A DHCP reservation for the Mac keeps the address stable; if it changes, run setup again and re-pair your devices.

Keep the port off public networks and never forward it through your router.

### 3. Trust the certificate on your devices

Export the **public** CA certificate and note its fingerprint:

```sh
openssl x509 -in "$HOME/Library/Application Support/Keyln/tls/rootCA.pem" -outform DER -out keyln-root.cer
openssl x509 -in "$HOME/Library/Application Support/Keyln/tls/rootCA.pem" -noout -fingerprint -sha256
```

Copy `keyln-root.cer` to the device and install it as a trusted root after comparing the fingerprint:

- **Windows**: in PowerShell, `Import-Certificate -FilePath .\keyln-root.cer -CertStoreLocation Cert:\CurrentUser\Root`, then restart the browser.
- **iOS / iPadOS**: open the file to install the profile, then turn it on under Settings → General → About → Certificate Trust Settings.
- **Android**: Settings → Security → Encryption & credentials → Install a certificate → CA certificate.
- **Mac browser preview**: import it into the login keychain with Keychain Access and set it to Always Trust for SSL.

Only ever copy `keyln-root.cer`. Never copy `rootCA.key`, `server.key`, `devices.json` or the whole data folder.

### 4. Install the background service and menu bar app

```sh
npm run service:install
npm run app:install
```

`service:install` copies the built runtime into the data folder and registers a per-user LaunchAgent (`local.keyln.host`) that starts at login. `app:install` puts a menu bar app in `~/Applications/Keyln.app`.

**Self-contained app (no Homebrew Node needed at run time):** `Keyln.app` can carry its own official Node, the Host runtime and the native helper, so macOS permissions stay attached to one stable, signed Node binary.

```sh
npm run node:fetch     # download the pinned official Node (SHA-256 checked) into .cache/node; add -- --from <tarball> to use a local copy
npm run app:build      # assemble dist/Keyln.app with Node, helper and runtime inside, then verify the signatures
npm run app:install    # build, install to ~/Applications and point the login service at the app
```

`app:install` replaces the previous app (kept as a hidden backup) and rewrites the LaunchAgent to run the Node inside the app; the old runtime in the data folder is left in place. To go back to the Homebrew-style service, run `npm run service:install -- --node /opt/homebrew/bin/node`. Node security updates now arrive by bumping the pinned version and rebuilding.

If you prefer to run Keyln by hand instead, use `npm start` (or double-click `Start-Keyln.command`) and keep that terminal open.

### 5. Grant keyboard permission

Opening apps needs no extra permission. Keyboard shortcuts and window control need **Accessibility**:

1. Run `npm run service:doctor`. It shows whether `accessibilityTrusted` and `eventPostingAllowed` are true for the background service.
2. If not, open System Settings → Privacy & Security → Accessibility and add the **Node binary the service uses** (shown as `node` by `npm run service:status`), then turn it on:
   - **Self-contained app** (`layout: "app"`): add `~/Applications/Keyln.app/Contents/Helpers/node`. The file picker may add the whole app instead, so the reliable way is Finder → right-click `Keyln.app` → **Show Package Contents** → `Contents/Helpers`, and drag `node` into the list.
   - **Homebrew-style service** (`layout: "legacy"`): click **+**, press ⌘⇧G and add the Node under `/opt/homebrew/Cellar/node/<version>/bin/node` and `~/Library/Application Support/Keyln/runtime/dist/keyln-helper`. Turn both on.
3. Run `npm run service:doctor` again (if it is still false, run `npm run service:restart` first).

The bundled Node is signed by the Node.js Foundation, and macOS keeps the permission across app rebuilds and pinned Node updates. Homebrew's Node is not, so **after a Homebrew Node upgrade** remove the old entry and add the new path again.

### 6. Pair a device

1. On the Mac, choose **Mac Management** in the Keyln menu bar app (or run `npm run service:admin`). It gives a short-lived login code and opens `https://<address>:8940/admin`.
2. In the management page, choose **Generate pairing code**.
3. On the device, open `https://<address>:8940` (the menu bar app's **Show QR Code…** helps with phones), enter the pairing code and a device name.
4. Back on the Mac, compare the request ID, tick the box and choose **Approve this device**.

Knowing the pairing code alone does not grant access; approval happens on the Mac. Device sessions last 30 days.


## Commands

| Command | What it does |
|---|---|
| `npm run service:status` | Service state, Node path, address and log folder |
| `npm run service:doctor` | Checks permissions in the real background context |
| `npm run service:start` / `stop` / `restart` | Control the background service (`stop` also disables start at login) |
| `npm run service:admin` | Print a short-lived Mac management login code |
| `npm run service:install` | Build and install or update the background service |
| `npm run service:uninstall` | Remove the service; keeps your data, certificates and pairings |
| `npm run node:fetch` | Download and verify the pinned official Node into `.cache/node` |
| `npm run app:build` | Assemble the self-contained `dist/Keyln.app` (run after `npm run build`) |
| `npm run app:install` | Build and install the self-contained app and switch the login service to it |
| `npm run app:release` | Build the app and package it as `dist/release/Keyln-<version>.zip` with a `.sha256` file, then unpack and check the zip (needs a clean git tree, or `-- --allow-dirty`). It does not upload or tag anything |
| `npm run restore` | Offline restore of the last valid layout (stop the Host first; revokes all devices) |

The `.command` files in the repository do the same from Finder: Start, Stop, Restart, Manage (login code) and Install-Keyln-Login.

## Data folder

All runtime data lives in `~/Library/Application Support/Keyln`: layout, backups, paired devices, approved scripts, certificates and logs. Set `KEYLN_DATA_DIR` to use another folder, with the same value for every command. To remove a developer install, run `npm run service:uninstall`, delete `~/Applications/Keyln.app`, delete the data folder if you no longer need it, and remove the Keyln CA from each device's trusted roots.

## Repository layout

```text
apps/web/              Browser client (TypeScript, no framework)
apps/host/             HTTPS/WSS server, pairing, persistence, actions, service
packages/contracts/    Shared types and runtime validation
native/macos-helper/   Swift helper: apps, windows, keyboard, icons
native/macos-menubar/  Swift menu bar app
scripts/               Build, setup, service and install scripts
tests/                 Automated tests and a fake-adapter browser fixture
```

- `npm run check` type-checks; `npm test` builds and runs the automated suite.
- `node tests/browser-fixture.mjs --grid-demo` starts a disposable UI preview on `127.0.0.1` with a fake adapter and sample pages; it never touches your real data.
- `npm run smoke:mac` is an explicit native check that opens Calculator once using a temporary data folder.
