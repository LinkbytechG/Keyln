# Changelog

All notable changes to Keyln are listed here. Versions follow [Semantic Versioning](https://semver.org): a patch release only fixes things, a minor release adds features and stays compatible, a major release needs you to do something or breaks compatibility. Downloads are on the [Releases](https://github.com/LinkbytechG/Keyln/releases) page.

## Unreleased

## 1.1.0 - 2026-12-01

### Added

- Exchange rates widget: 1-6 currencies against a base currency, picked from 161 currencies with a search field (code, English or Chinese name). Central bank reference rates from Frankfurter, fetched by the Mac only while the widget is placed.
- Exchange rate history: in Use mode, tap a widget row for a daily chart over 1M, 3M, 1Y or 5Y; drag across the chart to read a day.
- AI reminders: a card with Cancel and Jump on paired devices when Claude Code or Codex finishes a turn, or when Claude Code asks a multiple-choice question. Codex reminders are not yet tested end to end.

### Changed

- Codex threads that use automatic review no longer get approval cards.
- App icons stay cached when a device reconnects to the same Mac.

## 1.0.1 - 2026-11-29

### Added

- AI approvals: Claude Code and Codex permission requests shown on a paired device with Deny and Allow once.

### Fixed

- Finder keys with a saved folder work again; macOS now asks once whether Keyln may control Finder.

## 1.0.0 - 2026-11-26

First release: a self-contained `Keyln.app` with bundled Node.js, first-run setup of the background service, a menu bar app, and an update prompt when the app and service versions differ.
