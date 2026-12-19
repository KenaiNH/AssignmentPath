# AssignmentPath

AssignmentPath is a Chrome extension that finds related course materials when you open an assignment or quiz overview in Canvas. It shows ranked links to course pages and files, opens PDFs to matching pages in a viewer, and shows slide numbers for PowerPoint.

## Install and use

1. Clone or download this repository and extract it if you downloaded a ZIP.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and select the repository’s `extension` folder. [Chrome’s installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)
4. Sign in to Canvas on your `instructure.com` site. Refresh any Canvas tab you already had open, then click an assignment or quiz link from inside a course in the same tab.

On an open Canvas assignment or quiz, use **AssignmentPath → Open related materials** in the Chrome toolbar to reopen the panel.

## How it works

AssignmentPath uses your Canvas session to find materials linked from the assignment, listed in course modules, or available in course Files. It ranks them using course context and locally extracted text from Canvas pages, PDFs, Word documents, and PowerPoint decks. It can also use local English OCR on some image-only pages and slides.

Results are saved in your browser. Open **Scan details** to see coverage, or choose **Search more course files** to check another batch. **Refresh materials** starts a new scan.

Use **Search indexed materials** to try a phrase or acronym against saved course text. If results are sparse, **Find similar concepts** tries the optional local model. **Use keyword search** switches back.

See the [extension documentation](assignmentpath-extension.md) for more details.
