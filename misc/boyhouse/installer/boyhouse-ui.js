// SPDX-License-Identifier: GPL-3.0-only
// Read through MO2's game-process filesystem. Chromium's subprocess can live
// outside the virtual folder, and the native default URL omits the drive.
(() => {
  const sp = skyrimPlatform;
  sp.once("update", () => {
    const page = require("node:fs").readFileSync("Data/Platform/UI/index.html");
    sp.browser.loadUrl("data:text/html;base64," + page.toString("base64"));
  });
})();
