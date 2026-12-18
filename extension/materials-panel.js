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
      <p class="panel-message scan-date" hidden>Scanned <time></time></p>
      <div class="panel-actions" hidden>
        <button class="control refresh-materials" type="button">Refresh materials</button>
        <button class="control clear-course-results" type="button">Clear saved course results</button>
      </div>
    </section>
    <p class="sr-only" role="status"></p>
    <template>
      <li>
        <a target="_blank" rel="noopener">
          <span class="material-text"><span class="material-label"></span><small hidden></small></span>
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
  const scanDate = element.querySelector(".scan-date");
  const time = scanDate.querySelector("time");
  const actions = element.querySelector(".panel-actions");
  const refresh = actions.querySelector(".refresh-materials");
  const clear = actions.querySelector(".clear-course-results");

  function setIcon(icon) {
    const theme = element.dataset.theme ?? "light";
    icon.src = resourceUrl(`assets/${icon.dataset.icon}-${theme}.svg`);
  }

  function setTheme(theme) {
    element.dataset.theme = theme;
    for (const icon of panel.querySelectorAll("[data-icon]")) setIcon(icon);
  }

  function render(state, {
    links = [], status = "", scannedAt, canRefresh = false, canClear = false, refreshLabel = "Refresh materials",
  } = {}) {
    const loading = state === "loading";
    panel.hidden = state === "idle";
    panel.dataset.state = state;
    loadingStatus.hidden = !loading;
    skeletons.hidden = !loading;
    message.textContent = status;
    message.hidden = !status;
    materialsList.replaceChildren();
    for (const material of links) {
      const row = template.content.cloneNode(true);
      const link = row.querySelector("a");
      link.href = material.href;
      link.setAttribute("aria-label", `${material.accessibleLabel ?? material.label} (opens in a new tab)`);
      row.querySelector(".material-label").textContent = material.label;
      const reason = row.querySelector("small");
      reason.textContent = material.reason ?? "";
      reason.hidden = !material.reason;
      if (material.reason) link.setAttribute("aria-description", material.reason);
      setIcon(row.querySelector("[data-icon]"));
      materialsList.append(row);
    }
    materialsList.hidden = links.length === 0;
    scanDate.hidden = !scannedAt;
    if (scannedAt) {
      const date = new Date(scannedAt);
      time.dateTime = date.toISOString();
      time.textContent = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    }
    actions.hidden = !canRefresh && !canClear;
    refresh.hidden = !canRefresh;
    refresh.textContent = refreshLabel;
    clear.hidden = !canClear;
    announcement.textContent = loading ? loadingStatus.textContent.trim()
      : status || (links.length ? `${links.length} related materials found.` : "");
  }

  return { element, heading, refresh, clear, render, setTheme };
}
