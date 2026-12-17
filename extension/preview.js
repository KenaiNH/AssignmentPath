const themeSelect = document.querySelector("#theme");
const outcomeSelect = document.querySelector("#outcome");
const openButton = document.querySelector("#open-sample");
const refreshButton = document.querySelector("#refresh");
const retryButton = document.querySelector("#retry");
const closeButton = document.querySelector("#close-panel");
const panel = createMaterialsPanel((path) => path);
document.querySelector(".canvas-preview").append(panel.element);

let pendingTimer;
let lastCompleted;

function updateTheme() {
  const theme = themeSelect.value;
  document.documentElement.dataset.theme = theme;
  panel.setTheme(theme);
}

function renderPanel(state, failedRefresh = false) {
  panel.render(state, failedRefresh);
  refreshButton.hidden = failedRefresh || (state !== "results" && state !== "empty");
  retryButton.hidden = !failedRefresh && state !== "error" && state !== "limited";
  closeButton.hidden = state === "idle";
}

function runPreview(preserveResults) {
  clearTimeout(pendingTimer);
  if (!preserveResults) lastCompleted = undefined;

  const nextState = outcomeSelect.value;
  renderPanel("loading");
  panel.heading.focus();

  pendingTimer = setTimeout(() => {
    if (nextState === "error" && lastCompleted) {
      renderPanel(lastCompleted, true);
      return;
    }

    if (nextState !== "error") lastCompleted = nextState;
    renderPanel(nextState);
  }, samplePanelDelayMs);
}

themeSelect.value = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
updateTheme();
themeSelect.addEventListener("change", updateTheme);
openButton.addEventListener("click", () => runPreview(false));
refreshButton.addEventListener("click", () => runPreview(true));
retryButton.addEventListener("click", () => runPreview(true));
closeButton.addEventListener("click", () => {
  clearTimeout(pendingTimer);
  lastCompleted = undefined;
  renderPanel("idle");
  openButton.focus();
});
