# LUT Curves

Curve editor for 3D LUTs in `.cube` format, as an installable web app (PWA).

Load a `.cube`, adjust the grey-axis curves for R, G and B, and save it at the same resolution, or derive a 1D LUT and its inverse. Everything runs locally in the browser; no files are uploaded.

Live: https://lee11lee.github.io/3DLUT-Editor/

## Version

The version is shown next to the app name. On every release run `tools/bump-version.sh <version>`; it updates `index.html`, `sw.js` and `version.json` together. Open apps notice a newer `version.json` and show a Reload bar.
