# Releases and updating the board PCs

The extension needs no build step. A release is a ZIP of the `extension/` folder, created by GitHub Actions.
When a board PC starts, `tools/board-pc/update-and-start.ps1` installs the latest release if it is newer than
the installed one, and then starts Chrome with the dart page. Chrome loads the unpacked extension from
`<INSTALL_DIR>\extension`.

If anything fails (no network, no release, checksum mismatch, invalid ZIP, folder locked), the log says
`Update skipped: ...` and Chrome starts with the installed extension, which stays unchanged.

## Publishing a release

1. Bump the version in `extension/manifest.json`, `CONTENT_VERSION` (`content.js`) and
   `BACKGROUND_VERSION` (`background.js`), see `CLAUDE.md`. `npm test` checks that all three are equal.
2. Commit and push to `main`.
3. Create and push a tag that matches the version:

       git tag v1.0.1
       git push origin v1.0.1

The workflow `.github/workflows/release.yml` runs the tests, checks that the tag equals the manifest version,
and creates a GitHub release with `odmp-dart-bridge-<version>.zip` and `odmp-dart-bridge-<version>.zip.sha256`.
The ZIP contains the content of `extension/` (with `manifest.json` at its root).

Only releases are installed. A normal push to `main` never reaches the board PCs.

## Setup per board PC (one-time)

1. Copy `start-board.cmd` and `update-and-start.ps1` from `tools/board-pc/` to a folder on the PC, for example
   `C:\Dart\odmp-dart-bridge\board-pc\`. Keep both files in the same folder.
2. In `start-board.cmd` set `INSTALL_DIR` (default `C:\Dart\odmp-dart-bridge`) and `GITHUB_REPO`
   (`owner/name` of the repository that publishes the releases, e.g. `<your-github-name>/odmp.scolly`).
   A private repository needs the environment variable `ODMP_GITHUB_TOKEN` with a token that can read the
   releases; a public repository needs nothing.
3. Run `start-board.cmd` once and check in `update-and-start.log` (next to the script) that it says
   `Extension updated none -> <version>`. This creates `<INSTALL_DIR>\extension`.
4. Win+R → `shell:startup` → put a shortcut to `start-board.cmd` there. Remove any previous Chrome
   autostart and the autostart of the old extension.
5. Open `chrome://extensions` in Chrome, enable **Developer mode**, click **Load unpacked**
   and choose `<INSTALL_DIR>\extension`. Remove the old extension.
6. Click the extension icon and enter **Base URL**, **Token** and **Device** in the popup.

The folder must always stay at the same path: for unpacked extensions the ID depends on the path, and the
stored settings (base URL, token, device) depend on the ID. The update replaces the contents of
`<INSTALL_DIR>\extension` but keeps the path.

## How the update decides

- It reads the latest release of the repository (`/releases/latest`; drafts and pre-releases are ignored).
- The tag must look like `v1.2.3` or `1.2.3`. The release is installed only if it is newer than the version in
  the installed `manifest.json`. An older or equal release changes nothing.
- It downloads the ZIP and its `.sha256` file and compares the SHA-256 checksum. The checksum protects against
  damaged downloads, not against a manipulated release: whoever can publish releases controls the code
  on all board PCs.
- The ZIP must contain `manifest.json`, `content.js` and `background.js`, and the manifest version must equal the tag.
- The new folder is swapped in next to the old one; if the swap fails the old folder is restored.

## Versions

The version is shown at the top of the popup and helps with remote diagnosis: `source.version` in the sent
messages is the background version.

Note: if Chrome has not reloaded the service worker after an update, the old code is still running although
the popup already shows the new manifest version. Remedy: quit Chrome completely and restart it, or reload
the extension in `chrome://extensions`. The autostart script runs before Chrome starts, so this only matters if
Chrome is already running when the update is installed (the log then says so).
