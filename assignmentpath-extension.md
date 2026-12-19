# AssignmentPath extension

AssignmentPath opens the materials panel when a student follows an assignment or quiz link in Canvas. It verifies the Canvas session and overview, then shows saved results or discovers and ranks course materials locally. The toolbar can reopen the panel and launch an interactive preview.

## Use it in Canvas

1. Open **Extensions → Manage Extensions** in Chrome, then enable **Developer mode**.
2. Select **Load unpacked** and choose the `extension` directory. If AssignmentPath is already loaded, select **Reload** on its extension card.
3. Refresh any Canvas tab that was already open. From inside a course, click an assignment or quiz link in the current tab. Pressing Enter on a focused link works too.

The content script is enabled on HTTPS `*.instructure.com` sites. Supported destinations are `/courses/{course_id}/assignments/{id}` and `/courses/{course_id}/quizzes/{id}`, including assignment-backed quiz overviews. A matching Canvas module item can also open the panel when it redirects to a same-course overview. After a direct visit, reload, or history navigation, choose **Open related materials** from the AssignmentPath toolbar menu. The toolbar uses the active tab and accepts assignment and quiz overviews. Leaving the overview removes the panel and cancels pending loading. Press Escape while focused in the panel to dismiss it.

The Canvas panel uses the browser's light or dark preference. After a confirmed click, AssignmentPath uses the browser's Canvas session to verify the current account and the clicked overview on the same Canvas site. A closed assignment can still be verified when Canvas explicitly allows the student to view it. If verification fails, the panel withholds saved results. Returning to the Canvas tab rechecks access before restoring the visible results.

Completed results survive browser restarts in the extension's local IndexedDB storage. Reopening shows the saved order and scan date, including when the saved scan found zero materials. An assignment that Canvas explicitly associates with a Classic Quiz shares that quiz's results. Each verified Canvas account and site has its own results.

Discovery checks links in the overview first, then looks for files and Pages in the module named in the overview title, the module containing the overview, and neighboring modules. It also checks topical file titles in other accessible modules and searches course Files by the numbered topic and up to two keywords from the overview. When few filenames match, it samples recent PDFs and Office documents for text matches, including files with generic names. A scan considers up to 20 materials and reports limited coverage when it reaches a budget or a course list is unavailable. [Canvas Modules API](https://developerdocs.instructure.com/services/canvas/resources/modules) · [Canvas Files API](https://developerdocs.instructure.com/services/canvas/resources/files) · [Canvas Pages API](https://developerdocs.instructure.com/services/canvas/resources/pages)

Open **Scan details** even if the panel found no matches. It reports which counts came from the initial scan and the latest wider search. File counts cover materials the extension encountered. PDF page and slide counts distinguish inspected locations with no extractable text from skipped locations.

Select **Search more course files** to read one small batch beyond the initial search. It checks the course Files listing even when a filename has no matching keywords. Each click can start up to four new downloads, and the open panel remembers where to continue for up to eight listing pages. Additional matches appear below the existing results. A canceled or failed batch keeps the last saved results. Reopening shows the saved links and coverage, and a new wider search reuses indexed text when the file version matches.

AssignmentPath extracts visible text from Canvas Pages in an inert HTML template. It also reads PDFs, Word `.docx` documents, and PowerPoint `.pptx` presentations served directly by the same Canvas site. For files served by a supported Canvas file service, it can request a short-lived URL through the signed-in Canvas API and download the file without sending cookies or referrers to the file service or its delivery host. Word extraction preserves paragraphs. PowerPoint extraction follows presentation order and reads speaker notes when present. A scan starts at most four new file downloads. PDF and Word downloads are capped at 5 MiB each, and PowerPoint downloads at 10 MiB each. PDF and PowerPoint extraction reads up to 60 locations and up to 2,000 characters per location. Longer files are sampled from beginning to end with the original numbering. Office extraction also caps archive entry count and expanded XML. Scanned, unsupported, oversized, password-protected, and other redirected files can still be matched using titles and module context. [Canvas Files API](https://developerdocs.instructure.com/services/canvas/resources/files) · [PDF.js API](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html) · [Microsoft Word document structure](https://learn.microsoft.com/en-us/office/open-xml/word/structure-of-a-wordprocessingml-document) · [Microsoft PowerPoint speaker notes](https://learn.microsoft.com/en-us/office/open-xml/presentation/working-with-notes-slides)

Ranking keeps accessible links from the overview first, followed by files and Pages in the explicitly named module and then the module containing the overview. Within each group, TF-IDF similarity, title keywords, numbered topics, and date proximity determine the order. Related word forms and a small set of equivalent phrases contribute to matches. A lecture's strongest matching location contributes to its rank. The panel shows up to three matching slides or pages per file, how many locations were checked when coverage is partial, and which inspected locations had no extractable text.

Select a PDF page number to open the AssignmentPath viewer in a new tab at that page. Scroll through the full PDF or enter another page number in the toolbar. The viewer reads up to 5 MiB through the current Canvas session and renders the PDF locally. It offers both **Open in Canvas** and **Download PDF** as fallbacks. The file title also opens the standard Canvas file page. PowerPoint matches continue to show slide numbers. Refresh older saved results if they lack clickable page numbers.

When a PDF page or PowerPoint slide has no selectable words, AssignmentPath can try English OCR on up to six locations per file. It renders PDF pages and reads embedded PNG or JPEG pictures from PowerPoint. The extension bundles the recognition engine and language data, runs recognition locally, and stores the resulting text and location in the same index. Results identify matches that include OCR text and report limited OCR coverage. Image quality and file limits affect what the extension can read. [Tesseract.js local installation](https://github.com/naptha/tesseract.js/blob/v6.0.1/docs/local-installation.md)

Select **Refresh materials** to apply the ranking to an existing saved list or to check for course changes. The extension indexes bounded extracted text under the verified account and course and reuses it when the source and extractor versions match. If a refresh is interrupted after verification, the panel keeps the last completed list. **Clear saved course results** removes both saved lists and indexed material text for the current account and course. The next qualifying click discovers materials again. Results from the bundled sample build are replaced by real discovery on the first verified open.

## Refine results and try the local model

Enter a phrase or acronym under **Search indexed materials** to search up to 64 materials with saved course text. This reuses the local index and does not start a new Canvas discovery pass or file downloads. **Clear search** restores recommendations for the assignment. Some older index records can join the search after a refresh supplies their file title or page link.

When results are sparse or mostly based on metadata, select **Find similar concepts** to apply the optional 70% keyword and context score and 30% MiniLM similarity. It scores text already available to the panel. **Use keyword search** switches back. The two temporary search modes leave the saved recommendations intact.

On an assignment or quiz overview, select **Compare local model**, then open **Compare the top three results**. This runs one discovery and extraction pass and ranks those materials twice. The pilot uses 70% of the current score and 30% MiniLM similarity within the existing priority groups. The normal search stays in the saved results.

The paired timings include verification, discovery, and extraction for both scores. The model time also includes local model inference and reranking. The pilot compares up to 96 extracted sections and reuses session embeddings for unchanged text in the same course. The model and runtime are bundled locally.

## Run the preview

Open **AssignmentPath** from the Chrome toolbar and select **Open interactive preview**. Choose a theme and an outcome, then select **Open sample assignment**. You can also open `extension/preview.html` directly to inspect the preview during development.

The panel starts hidden. Opening the sample assignment shows the loading state for about a second, then displays the selected outcome. Results contain six placeholder links. Limited coverage shows three with a coverage message. Each link opens its matching placeholder in a separate tab. With the panel open, you can change the theme without restarting the preview.

Select **Refresh materials** after a completed scan, or **Retry incomplete scan** after a partial or failed scan. Both use the current sample outcome. A failed refresh retains the previous materials or previous empty result until a successful retry. Closing the panel cancels a pending scan and returns keyboard focus to **Open sample assignment**.

## Files and design details

| File | Role |
| --- | --- |
| [`manifest.json`](extension/manifest.json) and [`popup.html`](extension/popup.html) | Register the Canvas content script, browser navigation listener, and toolbar entry point. The manifest limits the content script and exposed visual resources to Instructure subdomains and grants the worker access to the supported Canvas file and delivery hosts. |
| [`canvas-routes.js`](extension/canvas-routes.js) and [`canvas-content.js`](extension/canvas-content.js) | Recognize Canvas routes and send trusted same-tab anchor clicks to the extension. The content script mounts the shared panel in a shadow root so Canvas styles stay outside it. It verifies the route before displaying results and cancels loading when the user leaves it. |
| [`canvas-navigation.js`](extension/canvas-navigation.js) | Holds an eight-second click record in the local extension worker. It confirms the expected navigation in the same tab and delivers the activation to the matching document. Records are consumed on delivery or expire. |
| [`canvas-api.js`](extension/canvas-api.js) | Verifies the current Canvas user and overview and resolves Classic Quiz IDs when Canvas returns them on assignment overviews. |
| [`canvas-discovery.js`](extension/canvas-discovery.js) | Resolves direct references, module materials and filenames through bounded, read-only API calls in the Canvas tab. |
| [`results-cache.js`](extension/results-cache.js) and [`material-links.js`](extension/material-links.js) | Save completed results and their metadata in the extension worker's IndexedDB. Rebuild navigable material links from validated resource identifiers. |
| [`material-extraction.js`](extension/material-extraction.js), [`material-download.js`](extension/material-download.js), [`document-parser.js`](extension/document-parser.js), and [`material-index.js`](extension/material-index.js) | Validate and bound file downloads, route parsing through Chrome’s offscreen document, and reuse versioned material text across scans. |
| [`pdf-text.mjs`](extension/pdf-text.mjs), [`office-text.mjs`](extension/office-text.mjs), and [`office-zip.mjs`](extension/office-zip.mjs) | Extract PDF pages, Word paragraphs, PowerPoint slides, and speaker notes within format-specific limits. |
| [`material-ranking.js`](extension/material-ranking.js) | Scores extracted content and metadata and supplies match explanations. |
| [`materials-panel.js`](extension/materials-panel.js), [`preview.html`](extension/preview.html), and [`preview.js`](extension/preview.js) | Share semantic material links, screen-reader announcements, and panel markup between Canvas and the toolbar preview. Separate preview controls add fixture outcomes, refresh, and retry. |
| [`styles.css`](extension/styles.css) | Styles both contexts. The Canvas overlay fits the viewport, while the preview panel moves below the sample assignment at narrow widths. The spinner respects reduced-motion preferences. |
| [`assets/`](extension/assets/) | Contains the extension icons and light and dark variants of the arrow and spinner. |
| [`sample-materials.html`](extension/sample-materials.html) | Provides a local anchor destination for each placeholder. |

The preview uses a fictional assignment and supports light and dark themes. CSS requests Inter when installed and falls back to Arial.

The click handoff uses Chrome's Web Navigation API. A fresh page and a same-document route change can confirm the earlier click. File parsing uses a local offscreen document. PDFs use the vendored PDF.js 6.5.438 legacy build, with the upstream licenses alongside the worker and font files. Chrome versions without offscreen document support use metadata for file matches. Compressed Office files also require support for native DEFLATE decompression. [Chrome Web Navigation API](https://developer.chrome.com/docs/extensions/reference/api/webNavigation) · [Chrome Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) · [PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438)

Chrome checks with simulated Canvas pages covered assignment and quiz links, keyboard activation, module redirects, same-document routing, navigation away while loading, and the toolbar preview.

Run `node --test` from the repository root for simulated Canvas verification, discovery, ranking, archive limits, and cache boundary tests. To exercise native IndexedDB, open `tests/results-cache.browser.html?phase=seed` in an isolated Chrome profile, restart Chrome with the same profile, then open the same page with `?phase=check`. Serve the repository from a local HTTP server and open `tests/material-pdf.browser.html` to exercise PDF, Word, PowerPoint, and Page extraction against synthetic materials. Each browser test reports its result on the page.
