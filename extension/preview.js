const themeSelect = document.querySelector("#theme");
const outcomeSelect = document.querySelector("#outcome");
const openButton = document.querySelector("#open-sample");
const refreshButton = document.querySelector("#refresh");
const retryButton = document.querySelector("#retry");
const closeButton = document.querySelector("#close-panel");
const panel = document.querySelector(".materials-panel");
const heading = document.querySelector("#materials-heading");
const loadingStatus = document.querySelector(".loading-status");
const skeletons = document.querySelector(".skeletons");
const message = document.querySelector(".panel-message");
const materialsList = document.querySelector(".material-links");
const materialTemplate = document.querySelector("#material-link");
const announcement = document.querySelector("#announcement");

const previewDelayMs = 1100;
const outcomes = {
  results: { count: 6, announcement: "Six related materials found." },
  limited: { count: 3, message: "Showing partial results. Some materials were unavailable." },
  empty: { count: 0, message: "No related materials could be found." },
  error: { count: 0, message: "The materials scan could not be completed." },
};

let pendingTimer;
let lastCompleted;

for (let number = 1; number <= outcomes.results.count; number += 1) {
  const row = materialTemplate.content.cloneNode(true);
  const link = row.querySelector("a");
  link.href = `sample-materials.html#material-${number}`;
  link.setAttribute("aria-label", `Material Placeholder ${number} (opens in a new tab)`);
  materialsList.append(row);
}

function updateTheme() {
  const theme = themeSelect.value;
  document.documentElement.dataset.theme = theme;
  for (const icon of panel.querySelectorAll("[data-icon]")) {
    icon.src = `assets/${icon.dataset.icon}-${theme}.svg`;
  }
}

function renderPanel(state, failedRefresh = false) {
  const loading = state === "loading";
  const outcome = outcomes[state];
  const count = outcome?.count ?? 0;
  let panelMessage = outcome?.message ?? "";

  if (failedRefresh) {
    panelMessage = count ? "Refresh failed. Showing the previous materials."
      : "Refresh failed. The previous scan found no related materials.";
  }

  panel.hidden = state === "idle";
  panel.dataset.state = failedRefresh ? "error" : state;
  loadingStatus.hidden = !loading;
  skeletons.hidden = !loading;
  message.textContent = panelMessage;
  message.hidden = !panelMessage;
  materialsList.hidden = count === 0;
  for (const [index, row] of Array.from(materialsList.children).entries()) {
    row.hidden = index >= count;
  }

  refreshButton.hidden = failedRefresh || (state !== "results" && state !== "empty");
  retryButton.hidden = !failedRefresh && state !== "error" && state !== "limited";
  closeButton.hidden = panel.hidden;
  announcement.textContent = loading ? loadingStatus.textContent.trim()
    : panelMessage || outcome?.announcement || "";
}

function runPreview(preserveResults) {
  clearTimeout(pendingTimer);
  if (!preserveResults) lastCompleted = undefined;

  const nextState = outcomeSelect.value;
  renderPanel("loading");
  heading.focus();

  pendingTimer = setTimeout(() => {
    if (nextState === "error" && lastCompleted) {
      renderPanel(lastCompleted, true);
      return;
    }

    if (nextState !== "error") lastCompleted = nextState;
    renderPanel(nextState);
  }, previewDelayMs);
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
