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
      <p class="panel-message wider-feedback" hidden></p>
      <details class="scan-details" hidden>
        <summary>Scan details</summary>
        <div class="scan-groups"></div>
      </details>
      <details class="ranking-comparison" hidden>
        <summary>Compare the top three results</summary>
        <p class="comparison-timing"></p>
        <h3>Current search</h3>
        <ol class="baseline-ranking"></ol>
        <h3>70/30 local model</h3>
        <ol class="hybrid-ranking"></ol>
      </details>
      <div class="panel-actions" hidden>
        <button class="control search-more" type="button" hidden>Search more course files</button>
        <button class="control cancel-search" type="button" hidden>Cancel wider search</button>
        <button class="control refresh-materials" type="button">Refresh materials</button>
        <button class="control compare-materials" type="button" hidden>Compare local model</button>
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
  const searchMore = actions.querySelector(".search-more");
  const cancelSearch = actions.querySelector(".cancel-search");
  const refresh = actions.querySelector(".refresh-materials");
  const compare = actions.querySelector(".compare-materials");
  const clear = actions.querySelector(".clear-course-results");
  const comparisonDetails = panel.querySelector(".ranking-comparison");
  const comparisonTiming = comparisonDetails.querySelector(".comparison-timing");
  const baselineRanking = comparisonDetails.querySelector(".baseline-ranking");
  const hybridRanking = comparisonDetails.querySelector(".hybrid-ranking");
  const feedback = element.querySelector(".wider-feedback");
  const scanDetails = element.querySelector(".scan-details");
  const scans = element.querySelector(".scan-groups");

  function setIcon(icon) {
    const theme = element.dataset.theme ?? "light";
    icon.src = resourceUrl(`assets/${icon.dataset.icon}-${theme}.svg`);
  }

  function setTheme(theme) {
    element.dataset.theme = theme;
    for (const icon of panel.querySelectorAll("[data-icon]")) setIcon(icon);
  }

  function comparisonItems(list, links) {
    list.replaceChildren(...(links.length ? links.map(({ label, reason }) => {
      const item = document.createElement("li");
      item.textContent = reason ? `${label} · ${reason}` : label;
      return item;
    }) : [Object.assign(document.createElement("li"), { textContent: "No related materials" })]));
  }

  function render(state, {
    links = [], status = "", scannedAt, canRefresh = false, canClear = false, canCompare = false,
    comparison, refreshLabel = "Refresh materials", canSearchMore = false, searchLabel = "Search more course files",
    searching = "", canCancelSearch = false, searchFeedback = "", scanGroups = [],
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
    comparisonDetails.hidden = !comparison;
    if (comparison) {
      const { baseline, hybrid, baselineMs, hybridMs, selected, total } = comparison;
      const seconds = (ms) => (ms / 1000).toFixed(2);
      comparisonTiming.textContent = `Current search ${seconds(baselineMs)} s. Local model ${seconds(hybridMs)} s. Scored ${selected} of ${total} text sections.`;
      comparisonItems(baselineRanking, baseline);
      comparisonItems(hybridRanking, hybrid);
    }
    feedback.textContent = searching || searchFeedback;
    feedback.hidden = !feedback.textContent;
    scanDetails.hidden = scanGroups.length === 0;
    scans.replaceChildren();
    for (const { label, lines } of scanGroups) {
      const title = document.createElement("h3");
      title.textContent = label;
      const list = document.createElement("ul");
      for (const line of lines) {
        const item = document.createElement("li");
        item.textContent = line;
        list.append(item);
      }
      scans.append(title, list);
    }
    const showCancel = Boolean(searching && canCancelSearch);
    actions.hidden = !canRefresh && !canClear && !canCompare && !canSearchMore && !showCancel;
    searchMore.hidden = !canSearchMore || Boolean(searching);
    searchMore.textContent = searchLabel;
    cancelSearch.hidden = !showCancel;
    refresh.hidden = !canRefresh;
    refresh.textContent = refreshLabel;
    clear.hidden = !canClear;
    compare.hidden = !canCompare;
    for (const button of [refresh, clear, compare]) button.disabled = Boolean(searching);
    announcement.textContent = loading ? loadingStatus.textContent.trim()
      : searching || searchFeedback || status || (links.length ? `${links.length} related materials found.` : "");
  }

  return { element, heading, refresh, clear, compare, searchMore, cancelSearch, render, setTheme };
}
