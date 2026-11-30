/* Run against a production preview with Playwright Chromium installed locally. */
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const source = path.resolve(__dirname, "../fixtures/swarmos-rejection-v1.json");

async function walkthrough(url, webgl) {
  const browser = await chromium.launch({ args: webgl
    ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
    : ["--disable-webgl", "--disable-3d-apis"] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    // Cache the lazy renderer, then cut network before FileReader sees the export.
    await page.locator("#btn-view-3d").click();
    if (webgl) {
      await page.locator("canvas.graph-canvas").waitFor();
      await page.locator("#btn-view-2d").click();
    } else {
      await page.waitForFunction(() => document.querySelector("#view-alert").textContent.includes("WebGL is unavailable"));
    }
    await page.context().setOffline(true);
    const requests = [];
    page.on("request", req => requests.push(req.url()));
    await page.locator("#file-input").setInputFiles(source);
    await page.getByText("SwarmOS run", { exact: true }).waitFor();
    for (let i = 0; i < 9; i++) await page.locator("#btn-fwd").click();
    assert.equal(await page.locator("#failure-summary").isVisible(), false);
    await page.locator("#btn-fwd").click();
    assert.match(await page.locator("#status").innerText(), /Applied 10 of 10/);
    const inspector = page.locator("#inspector");
    const activate = async selector => {
      await page.locator(selector).focus();
      await page.keyboard.press("Enter");
    };
    await activate("[data-cause-target='s4-handoff']");
    assert.match(await inspector.innerText(), /implementer → reviewer/);
    assert.match(await inspector.innerText(), /inferred/);
    await activate("[data-summary-target='s4-result']");
    assert.match(await inspector.innerText(), /acceptance requires a verified Git diff/);
    const status = await page.locator("#status").innerText();
    await activate("#btn-view-3d");
    if (webgl) {
      const canvas = page.locator("canvas.graph-canvas");
      await canvas.waitFor();
      assert.equal(await page.locator("#status").innerText(), status);
      assert.match(await page.locator("#graph-text").innerText(), /s4-call run_tests.*acceptance_failed/);
      // Pick the actual rendered failure marker, then use keyboard equivalents.
      await canvas.scrollIntoViewIfNeeded();
      const point = JSON.parse(await canvas.getAttribute("data-pick-points")).failures["s4-call"];
      const box = await canvas.boundingBox();
      await page.mouse.click(box.x + point[0], box.y + point[1]);
      assert.match(await inspector.innerText(), /Call status \(derived\)\s*Failed/);
      assert.match(await inspector.innerText(), /run_tests/);
      await activate("[data-edge-id='s4-handoff']");
      assert.match(await inspector.innerText(), /implementer → reviewer/);
      await activate("[data-failure-target='s4-result']");
      assert.match(await inspector.innerText(), /acceptance requires a verified Git diff/);
      await activate("#btn-view-2d");
      assert.equal(await page.locator("#status").innerText(), status);
      await activate("#btn-view-3d");
      await canvas.waitFor();
      await canvas.evaluate(node => node.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
      await page.waitForFunction(() => document.querySelector("#view-alert").textContent.includes("lost its WebGL context"));
    } else {
      await page.waitForFunction(() => document.querySelector("#view-alert").textContent.includes("WebGL is unavailable"));
    }
    assert.equal(await page.locator(".table-wrap").isVisible(), true);
    assert.equal(await page.locator("#status").innerText(), status);
    assert.match(await inspector.innerText(), /acceptance requires a verified Git diff/);
    await activate("#btn-back");
    assert.equal(await page.locator("#failure-summary").isVisible(), false);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    console.log(`PASS Chromium ${browser.version()} · ${webgl ? "software WebGL" : "no WebGL"} · offline import, 2D diagnosis, selection, replay, zero network requests`);
  } finally {
    await browser.close();
  }
}
async function main() {
  const { preview } = await import("vite");
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  try {
    const url = server.resolvedUrls.local[0];
    await walkthrough(url, true);
    await walkthrough(url, false);
  } finally {
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
