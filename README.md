# ODMP Dart Bridge

Browser extension for Chrome (and other Chromium browsers such as Edge or Opera). It reads the dart interface
(`https://game.scoliadarts.com/game`) and sends the matches via ODMP (`odmp/1`, Open Dart Match Protocol,
version 1.0) to an external receiver. There is no server backend of its own.

## Repo layout

| Path | Contents |
|---|---|
| `extension/` | The Chrome extension (manifest, content, background, popup) |
| `extension/lib/` | Modules: match model, validation, outbox, sender, session, configuration, caps |
| `tools/board-pc/` | Autostart and update scripts for the board PCs → [docs/auto-update.md](docs/auto-update.md) |
| `tools/replay/` | Replay of snapshot recordings against `content.js` (Node) → [tools/replay/README.md](tools/replay/README.md) |
| `docs/` | Further documentation |
| `tests/` | Unit tests (`node --test`) |

## Requirements

- Chrome (or Edge/Opera) on the board PC
- The dart page runs in the browser at `https://game.scoliadarts.com/game`
- An ODMP receiver reachable via HTTPS, with base URL and token (details per the receiver's documentation)
- For board PCs: PowerShell (included in Windows) for the update script, see [docs/auto-update.md](docs/auto-update.md)
- For the tests: Node.js

## Installation

Board PCs: installation from GitHub releases, autostart and update, see [docs/auto-update.md](docs/auto-update.md).

Manually:

1. Download the ZIP of a release (or clone the repo). The `extension/` folder must stay in the same place permanently.
2. Open `chrome://extensions` in Chrome and enable **Developer mode** at the top right.
3. **Load unpacked** and choose the `extension/` folder. Pin the icon via the puzzle symbol if needed.
4. Click the extension icon and enter in the popup:

| Field | Description |
|---|---|
| Base URL | Address of the ODMP receiver, `https://` only |
| Token | Access token for the receiver |
| Device | Device name, 1 to 40 characters, a separate one per board |

5. Open the dart page. The extension detects the running match automatically and sends the events.

## What is sent

- Detail level `throws` if every visit contains darts, otherwise `visits`. One visit without darts is enough for
  `visits` (the protocol asks for darts on every visit at `throws`). A match joined in the middle therefore
  stays at `visits`.
- A bust (the page shows "Überwurf", the history keeps the visit as 0) is sent as `bust: true` with the darts up to the
  busting one.
- The starter of every leg is the one the page marks (`leg-starter`), also for earlier legs of a match joined later.
  Without a marker it is derived from the visit counts.
- `match.updated` after every visit.
- `match.completed` at the end of the match.
- `match.corrected` after a correction on the board.
- Names are sent as the page shows them. No player IDs are sent.
- `source.version` in the messages is the version of the background script.

What the receiver does with it is described in the receiver's documentation.

## Duel, trial and doubles

The extension detects the number of sides itself: if the page shows two player panels it is a duel, with three a
trial (`sides` with 2 or 3 sides). In doubles matches one side contains several names. A change of the
number of sides or different names starts a new match.

## Snapshot recorder (debug)

1. Open the popup → enable **Record** (also applies to open tabs).
2. Play a complete game, ideally including a bust, leg win, match end and rematch.
3. In the popup click **Download as JSON**.
4. **Delete snapshots** empties the storage; switch recording off again afterwards.

Each snapshot contains a timestamp, cleaned body HTML (without scripts, styles, SVG contents), the raw result of
`extractGameData()` and the last sent state. Minimum interval 1 s, at most 1500 snapshots.
The recording can be played offline through `content.js` with [tools/replay](tools/replay/README.md) and shows
which ODMP events would be sent.

## Tests

    npm install
    npm test

## Troubleshooting

**The extension sends no data**
- Check in the popup: base URL, token and device entered? Status **Configured: yes**?
- Does the status say **Paused**? On `unauthorized` or `forbidden` sending pauses until the token is
  corrected. Then click **Resume sending** in the popup.
- **Last reject** shows the receiver's last rejection; the meaning of the code is in the
  receiver's documentation.
- **Warning** shows notes from the extension.
- Dart page open? The extension only runs on `game.scoliadarts.com`.

**Check errors in the background**
- In `chrome://extensions` click "Service worker" at the extension and check the console for errors.

**Extension disappears after a restart**
- For unpacked extensions Chrome may show the notice "Disable developer mode extensions". Close it, do not disable.

## Versioning

Currently `1.0.1`. On every change to `extension/`
the `version` in `manifest.json` is bumped (together with `CONTENT_VERSION` and `BACKGROUND_VERSION`); for the rule and
its reasoning see `CLAUDE.md`, for how updates are distributed see
[docs/auto-update.md](docs/auto-update.md).

## License

MIT, see [LICENSE](LICENSE).
