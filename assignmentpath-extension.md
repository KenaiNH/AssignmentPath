# AssignmentPath extension preview

AssignmentPath is an unpacked Chrome Manifest V3 extension. The toolbar action opens an interactive preview of the related Canvas materials panel from Figma. The preview uses a bundled Canvas backdrop and local fixture data. Its controls let a maintainer choose a panel theme and simulate a scan outcome independently of Canvas access.

## Run the preview

1. Open **Extensions → Manage Extensions** in Chrome, then enable **Developer mode**.
2. Select **Load unpacked** and choose the `extension` directory.
3. Open **AssignmentPath** from the Chrome toolbar and select **Open interactive preview**.
4. Choose a theme and an outcome, then select **Open sample assignment**. Try each outcome in both themes. You can also open `extension/preview.html` directly to inspect the preview during development.

The panel starts hidden. Opening the sample assignment shows the loading state for about a second, then displays the selected outcome. Results contain six placeholder links. Limited coverage shows three with a coverage message. Each link opens its matching placeholder in a separate tab. With the panel open, you can change the theme without restarting the preview.

Select **Refresh materials** after a completed scan, or **Retry incomplete scan** after a partial or failed scan. Both use the current sample outcome. A failed refresh retains the previous materials or previous empty result until a successful retry. Closing the panel cancels a pending scan and returns keyboard focus to **Open sample assignment**.

## Files and design details

| File | Role |
| --- | --- |
| [`manifest.json`](extension/manifest.json) and [`popup.html`](extension/popup.html) | Register a toolbar popup that links to the preview. The manifest declares zero extension or host permissions. |
| [`preview.html`](extension/preview.html) and [`preview.js`](extension/preview.js) | Define the panel, separate preview controls, semantic material links, screen-reader announcements, and the in-memory transitions. The simulated scan is a timer. Reloading the page resets the preview. |
| [`styles.css`](extension/styles.css) | Shares panel structure across Figma variants and changes colors through theme properties. The original 350 px width and overlay position are preserved at the design viewport. At narrower widths, the panel moves below the backdrop so it stays readable. The spinner respects reduced-motion preferences. |
| [`assets/`](extension/assets/) | Contains the original Figma backdrop and both theme variants of the arrow and spinner at their exported dimensions. |
| [`sample-materials.html`](extension/sample-materials.html) | Provides a local anchor destination for each placeholder. |

The six Figma panels cover results, loading, and no results in light and dark. The limited-coverage and failure variants use the same typography, rows, and status text styling. The preview labels and controls sit outside the Figma panel. CSS requests Inter when installed and falls back to Arial. [AssignmentPath design](https://www.figma.com/design/3p61HAx0oP5TaViCAvOxC2/AssignmentPath?node-id=0-1)

The technical blueprint describes the future Canvas click-to-overview handoff, account verification, durable cache, and material discovery, extraction, and ranking. This preview exercises the interface with a single sample assignment and tab-local state. [Technical blueprint](canvas_local_study_companion_technical_blueprint.md)
