# ODMP Dart Bridge

**Exception until the first release:** the version stays at `1.0.0`, do not bump it.
The three places must still be equal. After the first release the rule below applies again.

On **every** change to files in `extension/`, the `version` in
`extension/manifest.json` must be bumped in the same commit
(bugfix → patch, new feature → minor). Enter the same version in `CONTENT_VERSION`
(`content.js`) and `BACKGROUND_VERSION` (`background.js`) as well.

Reason: board PCs install updates from GitHub releases. A release is created by pushing a tag `v<version>`
that equals the manifest version (see `docs/auto-update.md`), and the update script only installs a release that is
newer than the installed version. The number is also shown in the popup and used for remote diagnosis
(`source.version` in sent messages is the background version). `tests/version.test.js` enforces that
all three places are equal.
