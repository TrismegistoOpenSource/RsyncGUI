# Changelog

## [3.3.0] - 2026-12-29

### Added
- **Profile search**: a box above the list filters by name, group, source or destination.

### Changed
- **New look**: *Activity*, *Log* and the groups are now in a side bar; new colours and a new icon.

### Fixed
- **Copies on Windows with a recent rsync**: rsync 3.5.2 from MSYS2 refused every local destination; the paths are now written in the form it accepts.
- **Buttons in *Activity***: they stay in place while a copy advances, so a click on *Stop* or *Follow* is no longer lost.
- **Progress bar**: the "running" animation no longer restarts every second.
- **Accented file names on macOS**: rsync is now asked to print them as they are in the log.

### Security
- **Job files**: the state of the copies and the shortened logs are now readable only by you.

Earlier versions are on the [releases page](https://github.com/TrismegistoOpenSource/RsyncGUI/releases).

[3.3.0]: https://github.com/TrismegistoOpenSource/RsyncGUI/compare/v3.2.0...v3.3.0
