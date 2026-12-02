# Keyln

**Turn a tablet or phone into a touch console for your Mac.**

![Keyln on a Surface tablet: app keys, Pages, a clock, quota widgets and exchange rates](docs/images/keyln.webp)

Keyln runs a small server on your Mac. Open it in the browser of a tablet or phone on the same local network, pair the device once, and each key you place runs a Mac action: open an app, bring a window forward, send a keyboard shortcut, run a macOS Shortcut, run a Shell script you approved on the Mac, or a sequence of steps.

There is no cloud service and no account. The Mac keeps everything in a private folder, and devices talk to it over HTTPS on your LAN.

## Features

- **Canvas**: keys, app and action groups, swipeable Pages, a clock, text, results and recent activity, placed and sized freely.
- **Actions**: apps, named windows, keyboard shortcuts, macOS Shortcuts, approved Shell scripts and step-by-step workflows.
- **Clear results**: every run shows whether the Mac received it, finished, failed, or the result is unknown. Unknown results are never retried.
- **Look**: built-in and custom themes, key colours, real Mac app icons, a built-in icon set, your own images and an optional Iconify search.
- **Exchange rates**: central bank reference rates for up to 16 currencies, or 16 currency pairs ("1 USD = 6.6504 CNY"); tap a row for a daily chart.
- **AI tools**: answer Claude Code and Codex permission requests, and get a card when they finish ([details](docs/ai-tools.md)).
- **More**: Codex and Claude Code quota widgets, a strip of running Mac apps, layout export and import, installable as a web app.

## Install

1. Download `Keyln-<version>.zip` from [Releases](https://github.com/LinkbytechG/Keyln/releases). Optionally compare `shasum -a 256 Keyln-<version>.zip` with the `.sha256` file beside it.
2. Unzip it and drag `Keyln.app` into `/Applications` or `~/Applications`. Keep the name `Keyln.app`.
3. Open it. Keyln is not notarized, so macOS refuses the first time: open System Settings → Privacy & Security and choose **Open Anyway**.
4. Follow the setup window. Choose your Mac's address; Keyln creates its certificates and starts its background service at login.
5. Finish the steps it lists:
   - **Export Device Certificate…** and install `keyln-root.cer` as a trusted root on each device (compare the SHA-256 fingerprint it shows).
   - **Accessibility**: add the app's `node` (the window can show it in Finder) under Privacy & Security → Accessibility, for shortcuts and window control.
   - **Pair**: choose **Mac Management** → **Generate pairing code**, open the address on the device (**Show QR Code…** helps), enter the code, then approve the device on the Mac.

The menu bar app keeps these actions, plus **Change Address…** and **Repair Service Location…** if you move the app.

Requirements: macOS 13 or later on Apple silicon, and a device with a modern browser (Edge, Chrome or Safari) on the same private network.

### Updating

Choose **Quit Keyln Menu**, replace `Keyln.app` in the same folder, open it (confirm **Open Anyway** if asked) and accept **Restart Service**. Accessibility stays granted while the app stays in the same place.

### Moving to another Mac

Export your layout from the management page, install and set up Keyln on the new Mac, pair your devices again, then import the layout. Apps are matched by bundle ID and the preview lists anything missing. Pairings, certificate keys and script approvals are never exported; scripts must be approved again.

## Using it

- **Edit** to add keys and components, set their action, label, icon and colour, and arrange pages. **Save** stores the layout on the Mac.
- **Use** to tap keys. Keyboard actions go to the app in front on the Mac; start a workflow with **Open app** if you need a specific target.
- **Shell scripts** are registered and approved on the Mac in the management page. A device only sends a script ID and allowed parameter values. Scripts run as your user without a sandbox, with a minimal `PATH` and a time limit of up to 60 seconds; any change needs approval again. Only approve scripts you trust.

## Security

- The Mac listens only on the address you chose, over HTTPS/WSS with its own certificate authority. Never bypass certificate warnings, and never forward the port through your router.
- Devices are approved on the Mac; knowing a pairing code is not enough. Sessions use `Secure`, `HttpOnly`, `SameSite=Strict` cookies, and the Mac stores only token hashes.
- A device can only trigger actions saved on the Mac, by ID. There is no endpoint that runs an arbitrary command, and one action runs at a time.
- The management page (`/admin`) accepts connections from the Mac itself only, with its own short-lived login code.
- AI approvals use a separate owner-only Unix socket that can only submit and withdraw requests.

If you find a security problem, please report it privately rather than in a public issue.

### Network use

Devices only ever talk to your Mac. The Mac itself goes online only for:

- **Exchange rates**: only while an Exchange rates widget is placed in a layout, the Mac contacts `api.frankfurter.dev` (v2 API) over HTTPS, sending currency codes only. The 161 currencies and their search names are built in. The rates are central bank reference rates, updated on working days. In Use mode, tap a row for a chart over 1M, 3M, 1Y or 5Y; the history chart is fetched the same way, on a tap and only for a currency pair that a saved Exchange rates widget shows; the request carries two currency codes and a start date.
- **Iconify search** (optional): only when you search for icons, the Mac sends your search words, and the names of the icons it shows, to `api.iconify.design`.

## Limitations

- The Mac side is macOS only. Keyboard actions support the ABC / U.S. layout and are refused during secure input or on a locked screen.
- Window matching uses exact window titles, so titles that change (such as web pages) may not match.
- The Codex and Claude Code quota widgets read local CLI status through experimental interfaces and may stop working after CLI updates.

## Removing Keyln

Quit the menu bar app, then stop and remove the login service in Terminal:

```sh
launchctl bootout gui/$(id -u)/local.keyln.host
rm ~/Library/LaunchAgents/local.keyln.host.plist
```

Delete `Keyln.app`, delete `~/Library/Application Support/Keyln` if you no longer need your layout and pairings, and remove the Keyln certificate from each device. A developer install can use `npm run service:uninstall` instead.

## Development

Build from source, run the tests or use the command line: see [docs/development.md](docs/development.md).

## License

MIT. See [LICENSE](LICENSE).
