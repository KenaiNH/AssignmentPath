const themeSelect = document.querySelector("#theme");
const outcomeSelect = document.querySelector("#outcome");
const openButton = document.querySelector("#open-sample");
const refreshButton = document.querySelector("#refresh");
const retryButton = document.querySelector("#retry");
const closeButton = document.querySelector("#close-panel");
const panel = createMaterialsPanel((path) => path);
document.querySelector(".canvas-preview").append(panel.element);

const samplePanelDelayMs = 1100;
const previewLinks = Array.from({ length: 6 }, (_, index) => ({
  href: `sample-materials.html#material-${index + 1}`,
  label: "Material Placeholder",
  accessibleLabel: `Material Placeholder ${index + 1}`,
}));
const sampleOutcomes = {
  results: { links: previewLinks },
  limited: { links: previewLinks.slice(0, 3), status: "Showing partial results. Some materials were unavailable." },
  empty: { status: "No related materials could be found." },
  error: { status: "The materials scan could not be completed." },
};

let pendingTimer;
let lastCompleted;

function updateTheme() {
  const theme = themeSelect.value;
  document.documentElement.dataset.theme = theme;
  panel.setTheme(theme);
}

function renderPanel(state, failedRefresh = false) {
  const outcome = sampleOutcomes[state];
  if (failedRefresh) {
    const status = outcome.links?.length ? "Refresh failed. Showing the previous materials."
      : "Refresh failed. The previous scan found no related materials.";
    panel.render("error", { ...outcome, status });
  } else {
    panel.render(state, outcome);
  }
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
