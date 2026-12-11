# LUT Curves

Curve editor for 3D LUTs in `.cube` format, as an installable web app (PWA).

Load a `.cube`, adjust the grey-axis curves for R, G and B, and save it at the same resolution, or derive a 1D LUT and its inverse. Everything runs locally in the browser; no files are uploaded.

Second page, **3D Grid** (`grid.html`): works directly on the grid points of the 3D LUT and writes a new 3D LUT. Masked 3D smoothing, soft gamut compression (masked by input level, hue and chroma) and resampling (tetrahedral or trilinear), with a rotatable point cloud, a before/after test chart or still, and roughness / change heatmaps. Both pages hand the LUT over to each other. Logic in `grid-core.js`, tests: `node tools/test-grid-core.js`.

Live: https://lee11lee.github.io/3DLUT-Editor/

## Version

The version is shown next to the app name. On every release run `tools/bump-version.sh <version>`; it updates `index.html`, `grid.html`, `sw.js` and `version.json` together. Open apps notice a newer `version.json` and show a Reload bar.
