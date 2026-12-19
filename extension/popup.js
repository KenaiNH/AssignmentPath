const openMaterials = document.querySelector(".open-materials");
const popupStatus = document.querySelector(".popup-status");

openMaterials.addEventListener("click", async () => {
  openMaterials.disabled = true;
  popupStatus.hidden = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null && await chrome.tabs.sendMessage(tab.id, { type: "canvas-overview-toolbar" }, { frameId: 0 })) {
      window.close();
      return;
    }
  } catch {
    // The active tab may not have the Canvas content script.
  } finally {
    openMaterials.disabled = false;
  }
  popupStatus.textContent = "Open a Canvas assignment or quiz overview first. If it’s already open, reload the tab.";
  popupStatus.hidden = false;
});
