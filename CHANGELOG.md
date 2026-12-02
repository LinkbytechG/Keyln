# Changelog

All notable changes to Keyln are listed here. Versions follow [Semantic Versioning](https://semver.org): a patch release only fixes things, a minor release adds features and stays compatible, a major release needs you to do something or breaks compatibility. Downloads are on the [Releases](https://github.com/LinkbytechG/Keyln/releases) page.

## Unreleased

### Added

- Exchange rates widget: a new Pairs form, next to Rates. Each row reads like a sentence, "1 USD = 6.6504 CNY", and every row can have its own base currency. Shows up to eight pairs at Standard size; a shorter widget shows fewer rows. Choose the form in Edit, or place it from the Library.
- Exchange rates Pairs form: a Compact spacing option in Edit. The title sits near the top, rows are packed closer, and a smaller centered footer sits on the bottom edge; the small (M) size shows three rows instead of two.
- Exchange rates widget: size it to its rows. In Edit, drag the bar on the widget's bottom edge to add or remove one rate at a time (1 to 16 rows), press the arrow keys on it, or use Rows shown in the settings card. The widget is then exactly as tall as those rows, with no empty space below; keys under it may no longer line up with the key grid. M and L remain as fixed sizes.

### Changed

- Exchange rates widget: up to 16 currencies (Rates, was 6) or 16 pairs (Pairs, was 8).

### Fixed

- The Form buttons in a widget's settings show their names ("Title", "Note") instead of internal ids.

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
