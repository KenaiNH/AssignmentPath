# AssignmentPath extension

AssignmentPath opens the Figma materials panel when a student follows an assignment or quiz link in Canvas. It briefly shows loading, then displays six bundled sample links. The toolbar retains an interactive preview for exercising the other panel states.

## Use it in Canvas

1. Open **Extensions → Manage Extensions** in Chrome, then enable **Developer mode**.
2. Select **Load unpacked** and choose the `extension` directory. If AssignmentPath is already loaded, select **Reload** on its extension card.
3. Refresh any Canvas tab that was already open. From inside a course, click an assignment or quiz link in the current tab. Pressing Enter on a focused link works too.

The content script is enabled on HTTPS `*.instructure.com` sites. Supported destinations are `/courses/{course_id}/assignments/{id}` and `/courses/{course_id}/quizzes/{id}`, including assignment-backed quiz overviews. A matching Canvas module item can also open the panel when it redirects to a same-course overview. New-tab opens, direct visits, reloads, history navigation, and quiz attempt pages leave the panel hidden. Leaving the overview removes the panel and cancels pending loading. Press Escape while focused in the panel to dismiss it.

The Canvas panel uses the browser's light or dark preference. Its links open the bundled sample material page. All displayed results come from the extension package. Canvas's own page navigation continues normally.

## Run the preview

Open **AssignmentPath** from the Chrome toolbar and select **Open interactive preview**. Choose a theme and an outcome, then select **Open sample assignment**. You can also open `extension/preview.html` directly to inspect the preview during development.

The panel starts hidden. Opening the sample assignment shows the loading state for about a second, then displays the selected outcome. Results contain six placeholder links. Limited coverage shows three with a coverage message. Each link opens its matching placeholder in a separate tab. With the panel open, you can change the theme without restarting the preview.

Select **Refresh materials** after a completed scan, or **Retry incomplete scan** after a partial or failed scan. Both use the current sample outcome. A failed refresh retains the previous materials or previous empty result until a successful retry. Closing the panel cancels a pending scan and returns keyboard focus to **Open sample assignment**.

## Files and design details

| File | Role |
| --- | --- |
| [`manifest.json`](extension/manifest.json) and [`popup.html`](extension/popup.html) | Register the Canvas content script, browser navigation listener, and toolbar entry point. The manifest limits the content script and exposed visual resources to Instructure subdomains. |
| [`canvas-routes.js`](extension/canvas-routes.js) and [`canvas-content.js`](extension/canvas-content.js) | Recognize Canvas routes and send trusted same-tab anchor clicks to the extension. The content script mounts the shared panel in a shadow root so Canvas styles stay outside it. It verifies the route before displaying results and cancels loading when the user leaves it. |
| [`canvas-navigation.js`](extension/canvas-navigation.js) | Holds an eight-second click record in the local extension worker. It confirms the expected navigation in the same tab and delivers the activation to the matching document. Records are consumed on delivery or expire. |
| [`materials-panel.js`](extension/materials-panel.js), [`preview.html`](extension/preview.html), and [`preview.js`](extension/preview.js) | Share semantic material links, screen-reader announcements, and panel markup between Canvas and the toolbar preview. Separate preview controls add fixture outcomes, refresh, and retry. |
| [`styles.css`](extension/styles.css) | Applies the Figma dimensions and theme properties in both contexts. The Canvas overlay fits the viewport, while the toolbar preview moves below its backdrop at narrow widths. The spinner respects reduced-motion preferences. |
| [`assets/`](extension/assets/) | Contains the original Figma backdrop and both theme variants of the arrow and spinner at their exported dimensions. |
| [`sample-materials.html`](extension/sample-materials.html) | Provides a local anchor destination for each placeholder. |

The six Figma panels cover results, loading, and no results in light and dark. The limited-coverage and failure variants use the same typography, rows, and status text styling. The preview labels and controls sit outside the Figma panel. CSS requests Inter when installed and falls back to Arial. [AssignmentPath design](https://www.figma.com/design/3p61HAx0oP5TaViCAvOxC2/AssignmentPath?node-id=0-1)

The click handoff uses Chrome's Web Navigation API. A fresh page and a same-document route change can confirm the earlier click. Canvas account verification, durable results, discovery, extraction, and ranking are future work described in the technical blueprint. [Chrome Web Navigation API](https://developer.chrome.com/docs/extensions/reference/api/webNavigation) · [Technical blueprint](canvas_local_study_companion_technical_blueprint.md)

Verification on a signed-in UT Canvas session confirmed that clicking an assignment from its course list opens the panel and that a sample link opens its bundled destination. Chrome checks with simulated Canvas pages covered assignment and quiz links, keyboard activation, module redirects, same-document routing, navigation away while loading, and the original toolbar preview.
