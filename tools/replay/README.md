# Replay

Replays a snapshot recording of the extension through `extension/content.js` and shows
which ODMP events (`updated`, `completed`, `corrected`) the extension would send. Every event
is checked with `validateMatch`.

## Create a recording
Open the popup -> switch on "Record", let a game run on the page, then
"Download as JSON". The file has the format
`{exportedAt, snapshots: [{t, iso, url, event, extracted, lastPayload, html}]}`.

## One-time setup
    cd tools/replay
    npm install

(From the repo root, the jsdom installed there is also sufficient.)

## Usage
    node tools/replay/replay.mjs <snapshots.json> [--out events.json] [--polls N] [--coverage]

For each snapshot the recorded HTML is loaded and the poll of `content.js` is triggered.
The state (leg detection, session) is kept between snapshots.

Output: one line per event with snapshot index and time, kind, `match_id` (8 characters),
outcome, leg score, `detail_level` and number of legs/visits; for invalid matches the
validation errors.

Options:
- `--out events.json` writes the events (`kind` + `match`) as JSON.
- `--polls N` calls the poll N times per snapshot (default 1). Some decisions need
  several consecutive polls, e.g. rematch detection after 6 empty polls.
- `--coverage` additionally prints which cases of the snapshot checklist the recording contains (Bull, 25,
  busts in the three variants, checkouts with 1/2 darts and with Bull, starter rotation, rematches, corrected
  events) and marks the missing ones. It looks at the last event of every match.

## Exit codes
- 0: all events valid
- 1: usage (no file given)
- 2: at least one event fails `validateMatch`
- 3: version constants (`manifest.json`, `CONTENT_VERSION`, `BACKGROUND_VERSION`) do not match
