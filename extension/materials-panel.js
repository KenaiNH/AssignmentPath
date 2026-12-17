const samplePanelDelayMs = 1100;

const sampleOutcomes = {
  results: { count: 6, announcement: "Six related materials found." },
  limited: { count: 3, message: "Showing partial results. Some materials were unavailable." },
  empty: { count: 0, message: "No related materials could be found." },
  error: { count: 0, message: "The materials scan could not be completed." },
};

function createMaterialsPanel(resourceUrl) {
  const element = document.createElement("div");
  element.className = "panel-root";
  element.innerHTML = `
    <section class="materials-panel" aria-labelledby="materials-heading" hidden>
      <h2 id="materials-heading" tabindex="-1">Related Canvas Materials</h2>
      <div class="divider" aria-hidden="true"></div>
      <div class="loading-status" hidden>
        <img class="spinner" data-icon="spinner" width="16" height="16" alt="">
        <p>Looking for related materials…</p>
      </div>
      <ul class="skeletons" aria-hidden="true" hidden>
        <li><span></span></li>
        <li><span></span></li>
      </ul>
      <p class="panel-message" hidden></p>
      <ul class="material-links" hidden></ul>
    </section>
    <p class="sr-only" role="status"></p>
    <template>
      <li>
        <a target="_blank" rel="noopener">
          <span>Material Placeholder</span>
          <img data-icon="arrow" width="14" height="14" alt="">
        </a>
      </li>
    </template>`;

  const panel = element.querySelector(".materials-panel");
  const heading = element.querySelector("#materials-heading");
  const loadingStatus = element.querySelector(".loading-status");
  const skeletons = element.querySelector(".skeletons");
  const message = element.querySelector(".panel-message");
  const materialsList = element.querySelector(".material-links");
  const template = element.querySelector("template");
  const announcement = element.querySelector("[role='status']");

  for (let number = 1; number <= sampleOutcomes.results.count; number += 1) {
    const row = template.content.cloneNode(true);
    const link = row.querySelector("a");
    link.href = resourceUrl(`sample-materials.html#material-${number}`);
    link.setAttribute("aria-label", `Material Placeholder ${number} (opens in a new tab)`);
    materialsList.append(row);
  }

  function setTheme(theme) {
    element.dataset.theme = theme;
    for (const icon of panel.querySelectorAll("[data-icon]")) {
      icon.src = resourceUrl(`assets/${icon.dataset.icon}-${theme}.svg`);
    }
  }

  function render(state, failedRefresh = false) {
    const loading = state === "loading";
    const outcome = sampleOutcomes[state];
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
    Array.from(materialsList.children).forEach((row, index) => { row.hidden = index >= count; });
    announcement.textContent = loading ? loadingStatus.textContent.trim()
      : panelMessage || outcome?.announcement || "";
  }

  return { element, heading, render, setTheme };
}
