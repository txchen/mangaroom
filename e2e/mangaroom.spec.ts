import { expect, test, type Page } from "@playwright/test";

async function openMobileReader(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/read/" + path);
  await expect(page.locator("img.page-image").first()).toBeVisible();
}

async function showHud(page: Page) {
  await page.mouse.click(195, 422);
  await expect(page.locator(".reader-root")).toHaveAttribute("data-hud-visible", "true");
}

async function openSettings(page: Page) {
  await showHud(page);
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-sheet")).toBeVisible();
}

async function pendingPage(page: Page, volumeId: string) {
  return page.evaluate(
    (id) =>
      new Promise<number | undefined>((resolve, reject) => {
        const req = indexedDB.open("mangaroom-local");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const row = db
            .transaction("pending_progress")
            .objectStore("pending_progress")
            .get([localStorage.getItem("mangaroom:reader")!, id]);
          row.onsuccess = () => resolve(row.result?.payload.pageIndex);
          row.onerror = () => reject(row.error);
          db.close();
        };
      }),
    volumeId,
  );
}

async function setProgress(
  page: Page,
  id: string,
  pageIndex: number,
  totalPages: number,
  readingMode = "single",
) {
  const url = "/api/volumes/" + encodeURIComponent(id) + "/progress";
  const { progress, revision } = await (await page.request.get(url)).json();
  const result = await page.request.put(url, {
    data: {
      pageIndex,
      totalPages,
      readingMode,
      spreadOffset: false,
      cropMargins: true,
      baseRevision: revision,
      version: (progress?.version ?? 0) + 1,
    },
  });
  expect(await result.json()).toMatchObject({ applied: true, progress: { pageIndex } });
}

test("first-open tap guide, HUD replay and live per-series crop", async ({ page }) => {
  await setProgress(page, "akane-signal/ch-01", 0, 8);
  await openMobileReader(page, "akane-signal/ch-01");
  const guide = page.getByTestId("tap-zone-overlay");
  await expect(guide).toBeVisible();
  await page.mouse.click(195, 422);
  await expect(guide).toBeHidden();
  await expect(page.locator(".reader-root")).toHaveAttribute("data-hud-visible", "false");
  await showHud(page);
  await page.getByTestId("hud-zones").click();
  await expect(guide).toBeVisible();
  await page.keyboard.press("Space");
  await expect(guide).toBeHidden();
  await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
  await openSettings(page);
  await page.getByTestId("crop-manual").click();
  const editor = page.getByRole("dialog", { name: "Margin crop" });
  const trim = page.getByTestId("trim-left");
  await trim.fill("12");
  await page.keyboard.press("Escape");
  const root = page.locator(".reader-root");
  await expect(root).toHaveAttribute("data-crop-mode", "auto");
  await openSettings(page);
  await page.getByTestId("crop-manual").click();
  await expect(trim).toHaveValue("0");
  await trim.fill("20");
  await expect(editor.locator("img")).toHaveAttribute("style", /width: 125%/);
  await editor.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await expect(page.getByTestId("spread-canvas").locator("img")).toHaveAttribute(
    "style",
    /width: 125%/,
  );
  await expect(guide).toHaveCount(0);
  await openSettings(page);
  await page.getByTestId("crop-manual").click();
  await trim.fill("5");
  await editor.getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("c");
  await expect(root).toHaveAttribute("data-crop-mode", "off");
  await page.keyboard.press("c");
  await expect(root).toHaveAttribute("data-crop-mode", "manual");
  await openSettings(page);
  await page.getByTestId("layout-vertical").click();
  await page.getByTestId("show-zones").click();
  await expect(guide).toBeVisible();
  await page.mouse.click(195, 422);
  await expect(page.locator(".vertical-page-img").first()).toHaveAttribute("style", /width: 125%/);
  await openSettings(page);
  await page.getByTestId("crop-aggressive").click();
  await page.goto("/read/kiri-no-machi/vol-01");
  await expect(page.locator(".vertical-page-img").first()).toBeVisible();
  await expect(page.locator(".reader-root")).toHaveAttribute("data-crop-mode", "auto");
});

test.describe("MangaRoom E2E", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("mangaroom:tap-guide-seen:v1", "1"));
  });
  test("1. Series bookshelf -> Series Detail -> Reader loads immutable whole packs (200 OK, zero Range requests)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    const packRequests: Array<{
      url: string;
      status: number;
      hadRangeHeader: boolean;
      cacheControl: string | null;
    }> = [];
    page.on("response", (res) => {
      if (res.url().includes("/c/kiri-no-machi/pack-") && res.url().endsWith(".bin")) {
        const reqHeaders = res.request().headers();
        packRequests.push({
          url: res.url(),
          status: res.status(),
          hadRangeHeader: Boolean(reqHeaders.range),
          cacheControl: res.headers()["cache-control"] ?? null,
        });
      }
    });

    await page.goto("/");

    const kiriCard = page.locator('[data-series-slug="kiri-no-machi"]');
    const akaneCard = page.locator('[data-series-slug="akane-signal"]');
    await expect(kiriCard).toBeVisible();
    await expect(akaneCard).toBeVisible();
    await expect(kiriCard).toContainText("2 Vols");
    await expect(akaneCard).toContainText("3 Chs");

    // Verify series covers decoded cleanly.
    for (const card of [kiriCard, akaneCard]) {
      const cover = card.locator("img.cover-img");
      await expect(cover).toBeVisible();
      await expect
        .poll(async () => cover.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
    }

    // Navigate to Series Detail for Kiri no Machi -> shows volume cover grid.
    await kiriCard.locator("a.series-link").click();
    await expect(page).toHaveURL(/\/series\/kiri-no-machi$/);
    const vol1Card = page.locator('[data-unit-id="kiri-no-machi/vol-01"]');
    const vol2Card = page.locator('[data-unit-id="kiri-no-machi/vol-02"]');
    await expect(vol1Card).toBeVisible();
    await expect(vol2Card).toBeVisible();
    await expect(page.locator(".hero-original")).toHaveText("霧の街");
    await expect(page.locator(".hero-labels span")).toHaveText([
      "Completed",
      "Mystery",
      "Adventure",
    ]);

    // Open Vol. 1: HUD hidden, page decodes from whole-pack 200 OK immutable response with ZERO Range requests.
    await vol1Card.locator("a.volume-link").click();
    await expect(page).toHaveURL(/\/read\/kiri-no-machi\/vol-01$/);
    await expect(page.locator(".reader-root")).toHaveAttribute("data-hud-visible", "false");

    const firstImg = page.locator("img.page-image").first();
    await expect(firstImg).toBeVisible();
    await expect
      .poll(async () => firstImg.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);

    await expect.poll(() => packRequests.length).toBeGreaterThan(0);
    expect(packRequests.every((r) => r.status === 200)).toBe(true);
    expect(packRequests.every((r) => !r.hadRangeHeader)).toBe(true);
    expect(packRequests[0]?.cacheControl).toContain("immutable");
  });

  test("2. Chapter series detail + seamless next/prev chapter chaining (Ch. 1 -> Ch. 2 -> Ch. 2.5)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/series/akane-signal");

    await expect(page.getByRole("heading", { name: "Akane Signal" })).toBeVisible();
    const rows = page.locator("ul.chapter-list li.chapter-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toHaveAttribute("data-unit-id", "akane-signal/ch-01");
    await expect(rows.nth(1)).toHaveAttribute("data-unit-id", "akane-signal/ch-02");
    await expect(rows.nth(2)).toHaveAttribute("data-unit-id", "akane-signal/ch-02-5");

    // Open Ch. 1 (8 pages).
    await rows.nth(0).locator("a.chapter-link").click();
    await expect(page).toHaveURL(/\/read\/akane-signal\/ch-01$/);
    const cornerBadge = page.locator('[data-testid="corner-page-badge"]');
    await expect(cornerBadge).toHaveText("1 / 8");

    // The transition is reversible without leaving the chapter.
    const stage = page.locator('[data-testid="reader-stage"]');
    const box = (await stage.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.locator('[data-testid="page-counter"]').click();
    await page.locator("#jump-page").fill("8");
    await page.locator("#jump-page").press("Enter");
    await expect(page.locator('[data-testid="page-counter"]')).toHaveText("8 / 8");

    const card = page.getByTestId("transition-card");
    await page.keyboard.press("ArrowLeft");
    await expect(card).toContainText("Finished: Ch. 1");
    await expect(card).toContainText("Next: Ch. 2");
    await page.keyboard.press("ArrowRight");
    await expect(cornerBadge).toHaveText("8 / 8");
    await page.mouse.click(65, 400);
    await expect(card).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/\/read\/akane-signal\/ch-02$/);
    await expect(cornerBadge).toHaveText("1 / 8");
    const toast = page.getByTestId("unit-toast");
    await expect(toast).toContainText("Ch. 2");
    await toast.getByRole("button").click();
    await expect(toast).toBeHidden();

    await page.keyboard.press("ArrowRight");
    await expect(card).toContainText("Previous: Ch. 1");
    await page.keyboard.press("ArrowLeft");
    await expect(cornerBadge).toHaveText("1 / 8");

    // Exercise the old Android fallbacks for dialogs and the next unit toast.
    await page.evaluate(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
      Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
      Reflect.deleteProperty(HTMLDialogElement.prototype, "closedBy");
    });
    // Disable transitions and confirm single-step chaining in both directions.
    await openSettings(page);
    await page.getByTestId("toggle-transition-card").uncheck();
    await page.getByTestId("close-settings").click();
    await page.locator('[data-testid="page-counter"]').click();
    await page.locator("#jump-page").fill("8");
    await page.locator("#jump-page").press("Enter");
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/\/read\/akane-signal\/ch-02-5$/);
    await expect(cornerBadge).toHaveText("1 / 6");
    await expect(page.locator('[data-testid="unit-toast"]')).toContainText("Ch. 2.5");
    await expect(page.getByTestId("unit-toast")).toBeVisible();

    // Pressing ArrowRight on page 1 of Ch. 2.5 chains back to last slot of Ch. 2 (8 / 8)!
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/\/read\/akane-signal\/ch-02$/);
    await expect(cornerBadge).toHaveText("8 / 8");

    // Reveal HUD and verify back arrow navigates to /series/akane-signal.
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.locator('[data-testid="reader-back-link"]').click();
    await expect(page).toHaveURL(/\/series\/akane-signal$/);
  });

  test("3. Desktop landscape RTL double-page pairing, Settings Sheet cover offset & crop, and wide spread solo", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/read/kiri-no-machi/vol-01");

    const root = page.locator(".reader-root");
    await expect(root).toHaveAttribute("data-reading-mode", "double");
    await expect(root).toHaveAttribute("data-hud-visible", "false");
    await expect(root).toHaveAttribute("data-crop-margins", "true");
    // Gestures are disabled until the manifest and saved progress are ready.
    await expect(page.getByTestId("spread-canvas")).toBeVisible();

    const stage = page.locator('[data-testid="reader-stage"]');
    const box = (await stage.boundingBox())!;

    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect(root).toHaveAttribute("data-hud-visible", "true");
    await page.locator('[data-testid="page-counter"]').click();
    const jumpInput = page.locator("#jump-page");
    await jumpInput.fill("1");
    await jumpInput.press("Enter");

    const spreadCanvas = page.locator('[data-testid="spread-canvas"]');
    await expect(spreadCanvas).toHaveAttribute("data-slot-pages", "0,1");
    await expect(spreadCanvas).toHaveCSS("gap", "0px");

    const frames = page.getByTestId("spread-canvas").locator(".page-frame");
    await expect(frames).toHaveCount(2);
    await expect(frames.nth(0)).toHaveAttribute("data-page-index", "1");
    await expect(frames.nth(1)).toHaveAttribute("data-page-index", "0");

    const [left, right] = await frames.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect()),
    );
    expect(left.height).toBe(right.height);
    expect(left.right).toBeCloseTo(right.left);
    // Spread alignment shows page 0 alone.
    await page.locator('[data-testid="open-settings"]').click();
    const settingsSheet = page.locator('[data-testid="settings-sheet"]');
    await expect(settingsSheet).toBeVisible();
    await expect(settingsSheet.getByText("Spread alignment", { exact: true })).toBeVisible();
    await page.locator('[data-testid="toggle-offset"]').click();
    await page.locator('[data-testid="close-settings"]').click();
    await expect(settingsSheet).toBeHidden();

    await expect(root).toHaveAttribute("data-spread-offset", "true");
    await expect(spreadCanvas).toHaveAttribute("data-slot-pages", "0");
    await expect(frames).toHaveCount(1);

    // ArrowLeft advances RTL to [1, 2] and auto-hides the HUD.
    await page.keyboard.press("ArrowLeft");
    await expect(root).toHaveAttribute("data-hud-visible", "false");
    await expect(spreadCanvas).toHaveAttribute("data-slot-pages", "1,2");
    await expect(frames.nth(0)).toHaveAttribute("data-page-index", "2");
    await expect(frames.nth(1)).toHaveAttribute("data-page-index", "1");

    // Interior mono page 1 is cropped by default (> 105% inner img width).
    const page1Frame = page.locator('.page-frame[data-page-index="1"]');
    await expect(page1Frame).toHaveAttribute("data-cropped", "true");
    const croppedImgWidthPercent = await page1Frame
      .locator("img.page-image")
      .evaluate((el: HTMLElement) => Number.parseFloat(el.style.width));
    expect(croppedImgWidthPercent).toBeGreaterThan(105);

    // Jump to page 10 (index 9, wide isSpread page) -> renders solo centered unsplit on desktop.
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.locator('[data-testid="page-counter"]').click();
    await page.locator("#jump-page").fill("10");
    await page.locator("#jump-page").press("Enter");
    await expect(spreadCanvas).toHaveAttribute("data-slot-wide", "true");
    await expect(spreadCanvas).toHaveAttribute("data-split-half", "none");
    await expect(spreadCanvas).toHaveAttribute("data-slot-pages", "9");
    await expect(frames).toHaveCount(1);
    await expect(frames.first()).toHaveAttribute("data-is-spread", "true");
  });

  test("4. Mobile viewport (390x844 & 932x430) stays 1-page despite remote double progress, splits wide spreads RTL, and persists progress", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setProgress(page, "kiri-no-machi/vol-01", 0, 25, "double");
    await page.goto("/read/kiri-no-machi/vol-01");

    const root = page.locator(".reader-root");
    await expect(root).toHaveAttribute("data-reading-mode", "single");
    await expect(root).toHaveAttribute("data-hud-visible", "false");
    await expect(root).toHaveAttribute("data-crop-margins", "true");
    await expect(page.getByTestId("spread-canvas").locator(".page-frame")).toHaveCount(1);

    const readerBg = await root.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(readerBg).toBe("rgb(0, 0, 0)");
    const themeColor = await page.locator('meta[name="theme-color"]').getAttribute("content");
    expect(themeColor).toBe("#000000");

    const firstFrame = page.getByTestId("spread-canvas").locator(".page-frame").first();
    await expect(firstFrame).toBeVisible();
    await expect
      .poll(async () =>
        firstFrame.locator("img.page-image").evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);

    const frameBox = (await firstFrame.boundingBox())!;
    expect(frameBox.width).toBeGreaterThanOrEqual(388);
    expect(frameBox.x).toBeLessThanOrEqual(1);

    const cornerBadge = page.locator('[data-testid="corner-page-badge"]');
    await expect(cornerBadge).toBeVisible();

    // Rotate to large phone landscape (932x430): MUST still stay 1-Page!
    await page.setViewportSize({ width: 932, height: 430 });
    await expect(root).toHaveAttribute("data-reading-mode", "single");
    await expect(page.getByTestId("spread-canvas").locator(".page-frame")).toHaveCount(1);

    await page.setViewportSize({ width: 390, height: 844 });
    const stage = page.locator('[data-testid="reader-stage"]');
    const box = (await stage.boundingBox())!;

    // Jump to wide spread page 10 (index 9) on portrait phone: renders 10R -> 10L -> 11.
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.locator('[data-testid="page-counter"]').click();
    await page.locator("#jump-page").fill("10");
    await page.locator("#jump-page").press("Enter");
    const spreadCanvas = page.locator('[data-testid="spread-canvas"]');
    await expect(spreadCanvas).toHaveAttribute("data-split-half", "right");
    await expect(page.locator('[data-testid="page-counter"]')).toHaveText("10R / 25");

    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.5);
    await expect(root).toHaveAttribute("data-hud-visible", "false");
    await expect(spreadCanvas).toHaveAttribute("data-split-half", "left");
    await expect(cornerBadge).toHaveText("10L / 25");

    const savePage11 = page.waitForResponse(
      (res) =>
        res.url().includes("/api/volumes/") &&
        res.url().endsWith("/progress") &&
        res.request().method() === "PUT" &&
        res.request().postDataJSON().pageIndex === 10 &&
        res.status() === 200,
    );
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.5);
    await expect(spreadCanvas).toHaveAttribute("data-split-half", "none");
    await expect(cornerBadge).toHaveText("11 / 25");
    await expect.poll(() => pendingPage(page, "kiri-no-machi/vol-01")).toBe(10);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await savePage11;

    await page.reload();
    await expect(root).toHaveAttribute("data-hud-visible", "false");
    await expect(root).toHaveAttribute("data-reading-mode", "single");
    await expect(cornerBadge).toHaveText("11 / 25");
  });

  test("5. Offline unit download -> offline reload & tap navigation -> reconnect syncs progress", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/series/kiri-no-machi");

    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true);

    // Download Vol. 2 for offline reading from Series Detail.
    const vol2Card = page.locator('[data-unit-id="kiri-no-machi/vol-02"]');
    await vol2Card.locator('[data-download-unit="kiri-no-machi/vol-02"]').click();
    await expect(vol2Card.locator('[data-testid="offline-badge"]')).toBeVisible();

    // Open Vol. 2 and confirm it is backed by local offline storage.
    await vol2Card.locator("a.volume-link").click();
    await expect(page).toHaveURL(/\/read\/kiri-no-machi\/vol-02$/);
    await expect(page.locator(".reader-root")).toHaveAttribute("data-offline-backed", "true");
    await expect
      .poll(async () =>
        page
          .locator("img.page-image")
          .first()
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);

    const failedContentRequests: string[] = [];
    page.on("requestfailed", (req) => {
      if (req.url().includes("/c/")) {
        failedContentRequests.push(req.url());
      }
    });

    await context.setOffline(true);

    // Reload the reader while completely offline (served by SW App Shell + OPFS/Cache packs).
    await page.reload();
    await expect(page.locator(".reader-root")).toHaveAttribute("data-offline-backed", "true");
    const cornerBadge = page.locator('[data-testid="corner-page-badge"]');
    await expect(cornerBadge).toHaveText("1 / 14");
    await expect
      .poll(async () =>
        page
          .locator("img.page-image")
          .first()
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);

    // Navigate 3 pages forward purely from offline OPFS/Cache storage.
    const stage = page.locator('[data-testid="reader-stage"]');
    const box = (await stage.boundingBox())!;
    for (const expectedLabel of ["2 / 14", "3 / 14", "4 / 14"]) {
      await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.5);
      await expect(cornerBadge).toHaveText(expectedLabel);
      await expect
        .poll(async () =>
          page
            .locator("img.page-image")
            .first()
            .evaluate((img: HTMLImageElement) => img.naturalWidth),
        )
        .toBeGreaterThan(0);
    }

    await expect.poll(() => pendingPage(page, "kiri-no-machi/vol-02")).toBe(3);

    expect(failedContentRequests).toEqual([]);

    // Reconnect and verify queued offline progress syncs automatically to D1.
    const syncResponse = page.waitForResponse(
      (res) =>
        res.url().includes("/api/volumes/") &&
        res.url().endsWith("/progress") &&
        res.request().method() === "PUT" &&
        res.status() === 200,
    );
    await context.setOffline(false);
    await syncResponse;

    const serverProgress = await page.evaluate(async () => {
      const res = await fetch("/api/volumes/kiri-no-machi%2Fvol-02/progress");
      return res.json() as Promise<{ progress: { pageIndex: number } | null }>;
    });
    expect(serverProgress.progress?.pageIndex).toBe(3);
  });

  test("a failed series download keeps the completed volume and offline covers", async ({
    page,
    context,
  }) => {
    await page.goto("/series/kiri-no-machi");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    let packs = 0;
    await page.route("**/pack-*.bin", (route) =>
      ++packs === 2 ? route.abort() : route.continue(),
    );
    await page.getByTestId("download-series-btn").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByTestId("offline-badge")).toHaveCount(1);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".hero-cover")).toHaveAttribute("src", /^blob:/);
    await expect(page.locator(".volume-card .cover-img").last()).toHaveAttribute("src", /^blob:/);
    await expect(page.locator(".volume-card").first().getByTestId("offline-badge")).toBeVisible();
  });

  test("fit scrolling allows native pan and a pinch anchors the off-center detail", async ({
    page,
  }) => {
    await openMobileReader(page, "akane-signal/ch-01");
    await openSettings(page);
    await page.getByTestId("fit-height").click();
    await page.getByTestId("close-settings").click();
    const stage = page.getByTestId("reader-stage");
    await expect(stage).toHaveCSS("touch-action", "pan-x pan-y");
    const canvas = page.getByTestId("spread-canvas");
    const before = (await canvas.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    for (const radius of [30, 60, 0]) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: !radius ? "touchEnd" : radius === 30 ? "touchStart" : "touchMove",
        touchPoints: radius ? [120 - radius, 120 + radius].map((x) => ({ x, y: 200 })) : [],
      });
    }
    await expect(stage).toHaveCSS("touch-action", "none");
    const after = (await canvas.boundingBox())!;
    expect(after.width).toBeCloseTo(before.width * 2, 0);
    expect(after.x + 2 * (120 - before.x)).toBeCloseTo(120, 0);
    expect(after.y + 2 * (200 - before.y)).toBeCloseTo(200, 0);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(stage).not.toHaveClass(/is-zoomed/);
  });

  test("rapid RTL right-hand taps and keys commit each slot once", async ({ page }) => {
    await setProgress(page, "akane-signal/ch-01", 0, 8);
    await page.addInitScript(() =>
      localStorage.setItem(
        "mangaroom:device-prefs:v1",
        JSON.stringify({ tapZonePreset: "right-hand" }),
      ),
    );
    await openMobileReader(page, "akane-signal/ch-01");
    await page.mouse.click(335, 310);
    await page.mouse.click(60, 745);
    await page.keyboard.press("ArrowLeft");
    const badge = page.getByTestId("corner-page-badge");
    await expect(badge).toHaveText("4 / 8");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.mouse.click(50, 240);
    await expect(badge).toHaveText("3 / 8");
    expect(
      await page.locator(".pager-track").evaluate((track) => track.getAnimations().length),
    ).toBe(0);
  });

  test("page turns stay local until a unit switch, then resume on a fresh device", async ({
    page,
    browser,
    baseURL,
  }) => {
    const id = "akane-signal/ch-01";
    await setProgress(page, id, 0, 8);
    const puts: number[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/progress"))
        puts.push(request.postDataJSON().pageIndex);
    });
    await openMobileReader(page, id);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const index of [1, 2, 3]) {
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => pendingPage(page, id)).toBe(index);
    }
    expect(puts).toEqual([]);
    await showHud(page);
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith("/progress"),
    );
    await page.getByTestId("next-unit").click();
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("corner-page-badge")).toHaveText("2 / 8");
    expect((await saved).ok()).toBe(true);
    expect(puts).toEqual([3]);
    const other = await browser.newPage({ baseURL });
    try {
      await openMobileReader(other, id);
      await expect(other.getByTestId("corner-page-badge")).toHaveText("4 / 8");
    } finally {
      await other.close();
    }
  });

  test("an aligned adjacent preview lands unchanged, even with a stalled resume request", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() =>
      localStorage.setItem(
        "mangaroom:device-prefs:v1",
        JSON.stringify({ showTransitionCard: false }),
      ),
    );
    await setProgress(page, "akane-signal/ch-02", 0, 8);
    await page.goto("/read/akane-signal/ch-02");
    const canvas = page.getByTestId("spread-canvas");
    await expect(canvas).toHaveAttribute("data-slot-pages", "0,1");
    await page.keyboard.press("o");
    await expect(canvas).toHaveAttribute("data-slot-pages", "0");
    await page.mouse.click(640, 400);
    await page.getByTestId("prev-unit").click();
    await expect(page).toHaveURL(/ch-01$/);
    await expect(canvas).toHaveAttribute("data-slot-pages", "0,1");
    await page.keyboard.press("End");
    await expect(page.locator('.pager-slot[inert] [data-slot-pages="0"] img')).toBeVisible();
    await page.mouse.wheel(-100, 1);
    await expect(page).toHaveURL(/ch-02$/);
    await expect(canvas).toHaveAttribute("data-slot-pages", "0");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/progress", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await gate;
      await route.continue();
    });
    await page.reload();
    try {
      await expect(canvas).toHaveAttribute("data-slot-pages", "0");
      await page.keyboard.press("ArrowLeft");
      await expect(canvas).toHaveAttribute("data-slot-pages", "1,2");
    } finally {
      release();
    }
  });

  test("late progress acknowledgement cannot roll back a newer unsynced page", async ({ page }) => {
    await setProgress(page, "akane-signal/ch-01", 0, 8);
    await openMobileReader(page, "akane-signal/ch-01");
    let release!: () => void;
    const delay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/progress", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      if (route.request().postDataJSON().pageIndex === 2) return route.abort();
      const response = await route.fetch();
      await delay;
      await route.fulfill({ response });
    });
    const first = page.waitForResponse("**/progress");
    for (const index of [1, 2]) {
      const sent = page.waitForRequest("**/progress");
      await page.keyboard.press("ArrowLeft");
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      expect((await sent).postDataJSON().pageIndex).toBe(index);
    }
    release();
    await (await first).finished();
    await page.reload();
    await expect(page.getByTestId("corner-page-badge")).toHaveText("3 / 8");
  });

  test("Series layout and direction hints yield to explicit device settings", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/c/kiri-no-machi/manifest.json", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), defaultLayout: "webtoon", defaultDirection: "ltr" },
      });
    });
    await page.goto("/read/kiri-no-machi/vol-01");
    await expect(page.locator(".vertical-strip")).toHaveCSS("gap", "0px");
    await expect(page.locator('input[type="range"]')).toHaveAttribute("dir", "ltr");
    await page.evaluate(() =>
      localStorage.setItem(
        "mangaroom:device-prefs:v1",
        JSON.stringify({ readingMode: "single", readingDirection: "rtl" }),
      ),
    );
    await page.reload();
    await expect(page.getByTestId("spread-canvas").locator(".page-frame").first()).toBeVisible();
    await expect(page.locator('input[type="range"]')).toHaveAttribute("dir", "rtl");
  });

  test("6. Vertical strip lazy loads, saves progress, restores Webtoon mode and continues", async ({
    page,
  }) => {
    await setProgress(page, "kiri-no-machi/vol-01", 0, 25);
    await openMobileReader(page, "kiri-no-machi/vol-01");
    await openSettings(page);
    await page.getByTestId("layout-vertical").click();
    const strip = page.locator(".vertical-strip");
    await expect(strip).toHaveCSS("gap", "8px");
    await page.getByTestId("toggle-webtoon").check();
    await expect(strip).toHaveCSS("gap", "0px");
    await page.getByTestId("close-settings").click();
    await expect(strip.locator("img").first()).toBeVisible();
    const later = strip.locator('[data-page-index="17"]');
    await expect(later.locator("img")).toHaveCount(0);
    const placeholderHeight = (await later.boundingBox())!.height;
    expect(placeholderHeight).toBeGreaterThan(200);
    const saved = page.waitForResponse(
      (r) =>
        r.url().endsWith("/progress") &&
        r.request().method() === "PUT" &&
        r.request().postDataJSON().pageIndex === 17,
    );
    await later.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await expect(page.getByTestId("corner-page-badge")).toHaveText("18 / 25");
    await expect(later.locator("img")).toBeVisible();
    await expect(later).toBeInViewport();
    expect(Math.abs((await later.boundingBox())!.y)).toBeLessThan(2);
    await expect(strip.locator('[data-page-index="0"] img')).toHaveCount(0);
    await expect(later.locator("img")).toHaveAttribute("style", /width: 100%/);
    await later.evaluate((el) => {
      el.parentElement!.parentElement!.scrollTop += el.offsetHeight * 0.2;
    });
    await expect
      .poll(() => later.evaluate((el) => -el.getBoundingClientRect().top / el.offsetHeight))
      .toBeCloseTo(0.2, 2);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect
      .poll(() => later.evaluate((el) => -el.getBoundingClientRect().top / el.offsetHeight))
      .toBeCloseTo(0.2, 2);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().readingMode).toBe("single");
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(strip).toHaveCSS("gap", "0px");
    await expect(later).toBeInViewport();
    await expect(page.getByTestId("corner-page-badge")).toHaveText("18 / 25");
    await showHud(page);
    await page.getByTestId("page-counter").click();
    await page.locator("#jump-page").fill("3");
    await page.locator("#jump-page").press("Enter");
    await expect(strip.locator('[data-page-index="2"]')).toBeInViewport();
    await page.getByTestId("vertical-next-unit-btn").click();
    await expect(page).toHaveURL(/vol-02$/);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 14");
    await expect(strip.locator('[data-page-index="0"] img')).toBeInViewport();
  });

  test("7. L-Shape guide, LTR taps, swipe, arrows, scrubber and white theme", async ({ page }) => {
    await page.clock.install();
    await setProgress(page, "akane-signal/ch-01", 0, 8);
    await openMobileReader(page, "akane-signal/ch-01");
    await openSettings(page);
    await page.getByTestId("dir-ltr").click();
    await page.getByTestId("theme-white").click();
    await page.getByTestId("tap-preset-l-shape").click();
    const guide = page.getByTestId("tap-zone-overlay");
    await expect(guide).toHaveAttribute("data-preset", "l-shape");
    await expect(guide.locator(".tap-zone-label")).toHaveCount(3);
    await expect(guide).toContainText("Tap anywhere to close");
    await page.clock.fastForward(5000);
    await expect(guide).toBeVisible();
    await expect(guide).toHaveCSS("opacity", "1");
    await page.mouse.click(60, 730);
    await expect(guide).toBeHidden();
    expect(
      await page.locator(".pager-track").evaluate((track) => track.getAnimations().length),
    ).toBe(0);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
    await expect(page.getByTestId("reader-stage")).toHaveCSS(
      "background-color",
      "rgb(244, 244, 241)",
    );
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#f4f4f1");
    const badge = page.getByTestId("corner-page-badge");
    await page.mouse.click(60, 730);
    await expect(badge).toHaveText("2 / 8");
    await page.mouse.click(320, 400);
    await expect(badge).toHaveText("3 / 8");
    await page.keyboard.press("ArrowLeft");
    await expect(badge).toHaveText("2 / 8");
    await page.mouse.move(300, 400);
    await page.mouse.down();
    await page.mouse.move(80, 400, { steps: 6 });
    const incoming = page.locator(".spread-canvas[data-slot-pages='2']");
    await expect(incoming.locator("img")).toBeInViewport();
    await page.mouse.up();
    await expect(badge).toHaveText("3 / 8");
    await showHud(page);
    const slider = page.getByTestId("page-scrubber");
    await expect(slider).toHaveAttribute("dir", "ltr");
    await slider.evaluate(async (input: HTMLInputElement) => {
      for (const value of [3, 4, 5]) {
        input.valueAsNumber = value;
        input.dispatchEvent(new Event("input"));
        await Promise.resolve();
      }
    });
    await expect(page.getByTestId("page-counter")).toHaveText("6 / 8");
    const canvas = page.getByTestId("spread-canvas");
    await expect(canvas).toHaveAttribute("data-slot-pages", "2");
    await slider.dispatchEvent("change");
    await expect(canvas).toHaveAttribute("data-slot-pages", "5");
    await page.getByTestId("reader-back-link").click();
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#fafafa");
  });

  test("8. Quick switch, one-row HUD and chapter picker", async ({ page }) => {
    await openMobileReader(page, "akane-signal/ch-01");
    await showHud(page);
    await expect(page.getByTestId("prev-unit")).toBeDisabled();
    expect((await page.getByTestId("next-unit").boundingBox())!.x).toBeLessThan(
      (await page.getByTestId("prev-unit").boundingBox())!.x,
    );
    const centers = await page.locator(".bottom-capsule > *").evaluateAll((nodes) =>
      nodes.map((el) => {
        const box = el.getBoundingClientRect();
        return box.top + box.height / 2;
      }),
    );
    expect(centers).toHaveLength(4);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
    await page.getByTestId("next-unit").click();
    await expect(page).toHaveURL(/ch-02$/);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
    await showHud(page);
    await page.getByTestId("prev-unit").click();
    await expect(page).toHaveURL(/ch-01$/);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
    await showHud(page);
    await page.getByTestId("open-chapter-drawer").click();
    const picker = page.getByTestId("chapter-drawer");
    await expect(picker.locator('[aria-current="true"]')).toHaveAttribute(
      "data-drawer-unit",
      "ch-01",
    );
    await setProgress(page, "akane-signal/ch-02-5", 3, 6);
    await picker.locator('[data-drawer-unit="ch-02-5"]').click();
    await expect(picker).toBeHidden();
    await expect(page).toHaveURL(/ch-02-5$/);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("4 / 6");
    await showHud(page);
    await expect(page.getByTestId("next-unit")).toBeDisabled();
  });

  test("9. Shelf search, unread badges, filter pills, sort and mobile resume", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setProgress(page, "akane-signal/ch-01", 7, 8);
    await setProgress(page, "akane-signal/ch-02", 0, 8);
    await setProgress(page, "akane-signal/ch-02-5", 0, 6);
    await setProgress(page, "kiri-no-machi/vol-01", 24, 25);
    await setProgress(page, "kiri-no-machi/vol-02", 13, 14);
    await page.goto("/");
    const cards = page.locator(".series-card");
    await expect(cards).toHaveCount(3);
    await expect(cards.first().getByTestId("unread-badge")).toContainText("2");
    await expect(cards.nth(1).getByTestId("unread-badge")).toHaveCount(0);
    await page.getByTestId("shelf-sort").selectOption("recent");
    await expect(cards.first()).toHaveAttribute("data-series-slug", "kiri-no-machi");
    await page.getByTestId("shelf-sort").selectOption("unread");
    await expect(cards.first()).toHaveAttribute("data-series-slug", "akane-signal");
    await page.getByTestId("shelf-search").fill("SIGNAL");
    await expect(cards).toHaveCount(1);
    await cards.locator("a").click();
    const rows = page.locator(".chapter-row");
    await expect(rows.first()).toContainText("✓ Read");
    await page.getByTestId("unit-sort").click();
    await expect(rows.first()).toContainText("Ch. 2.5");
    await page.getByRole("button", { name: "Unread", exact: true }).click();
    await expect(rows).toHaveCount(2);
    await page.getByTestId("unit-sort").click();
    await expect(rows.first()).toHaveAttribute("data-unit-id", "akane-signal/ch-02");
    await rows.first().locator("[data-download-unit]").click();
    await expect(rows.first().getByTestId("offline-badge")).toBeVisible();
    await page.getByRole("button", { name: "Offline", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute("data-unit-id", "akane-signal/ch-02");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(rows).toHaveCount(3);
    const fab = page.getByTestId("series-primary-cta");
    await expect(fab).toHaveText("Resume");
    await expect(fab).toBeInViewport();
    await expect(fab).toHaveCSS("position", "fixed");
  });

  test("10. Screen lock follows visibility, the preference and reader lifetime", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const log = (entry: string) => {
        document.documentElement.dataset.locks =
          (document.documentElement.dataset.locks ?? "") + entry;
      };
      Object.defineProperty(navigator, "wakeLock", {
        value: {
          request: async (kind: string) => {
            log(kind);
            return { release: async () => log("-") };
          },
        },
      });
    });
    await openMobileReader(page, "akane-signal/ch-01");
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-locks", "screen");
    for (const hidden of [true, false]) {
      await page.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    }
    await expect(root).toHaveAttribute("data-locks", "screen-screen");
    await openSettings(page);
    await page.getByTestId("toggle-wake-lock").uncheck();
    await expect(root).toHaveAttribute("data-locks", "screen-screen-");
    await page.getByTestId("toggle-wake-lock").check();
    await page.getByTestId("close-settings").click();
    await page.getByTestId("reader-back-link").click();
    await expect(root).toHaveAttribute("data-locks", "screen-screen-screen-");
  });

  test("11. LTR persists across rotation, including split halves and double-page order", async ({
    page,
  }) => {
    await setProgress(page, "kiri-no-machi/vol-01", 9, 25);
    await openMobileReader(page, "kiri-no-machi/vol-01");
    await openSettings(page);
    await page.getByTestId("dir-ltr").click();
    await page.getByTestId("theme-dark").click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-sheet")).toBeHidden();
    await expect(page.getByTestId("spread-canvas")).toHaveAttribute("data-split-half", "left");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("corner-page-badge")).toHaveText("10R / 25");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.keyboard.press("Home");
    await expect(page.getByTestId("spread-canvas").locator(".page-frame")).toHaveCount(2);
    await expect(page.getByTestId("spread-canvas").locator(".page-frame").first()).toHaveAttribute(
      "data-page-index",
      "0",
    );
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#181a1f");
  });

  test("app theme follows the system, persists overrides and restores chrome after reading", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    const theme = page.getByTestId("theme-toggle");
    const check = async (mode: "light" | "dark") => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await expect(page.locator("body")).toHaveCSS(
        "background-color",
        mode === "light" ? "rgb(250, 250, 250)" : "rgb(11, 11, 11)",
      );
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
        "content",
        mode === "light" ? "#fafafa" : "#0b0b0b",
      );
    };
    await check("dark");
    await theme.click();
    await check("light");
    await page.reload();
    await check("light");
    await theme.click();
    await page.emulateMedia({ colorScheme: "light" });
    await check("dark");
    await page.reload();
    await check("dark");
    await theme.click();
    await check("light");
    await openMobileReader(page, "akane-signal/ch-01");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#000000");
    await showHud(page);
    await page.getByTestId("reader-back-link").click();
    await check("dark");
  });

  test("Mixed shelf counts, filtered sections, picker and cross-kind navigation", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const card = page.locator('[data-series-slug="late-edition"]');
    await expect(card).toContainText("1 Vol · 1 Ch");
    await page.getByTestId("language-toggle").click();
    await expect(card).toContainText("1 卷 · 1 话");
    await card.locator(".series-link").click();
    const headings = page.locator(".units-section h3");
    await expect(headings).toHaveText(["卷", "话"]);
    await page.getByTestId("language-toggle").click();
    await expect(headings).toHaveText(["Volumes", "Chapters"]);
    await page.locator(".chapter-row [data-download-unit]").click();
    await expect(page.locator(".chapter-row [data-remove-unit]")).toBeVisible();
    await page.getByRole("button", { name: "Offline", exact: true }).click();
    await expect(headings).toHaveText(["Chapters"]);
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.locator(".volume-grid .volume-link").click();
    await expect(page.locator("img.page-image").first()).toBeVisible();
    await showHud(page);
    await page.getByRole("button", { name: "Next chapter" }).click();
    await expect(page).toHaveURL(/ch-01-5$/);
    await expect(page.locator("img.page-image").first()).toBeVisible();
    await showHud(page);
    await page.getByRole("button", { name: "Previous volume" }).click();
    await expect(page).toHaveURL(/vol-12$/);
    await expect(page.locator("img.page-image").first()).toBeVisible();
    await showHud(page);
    await page.getByTestId("open-chapter-drawer").click();
    await expect(page.getByTestId("chapter-drawer").locator("h3")).toHaveText([
      "Volumes",
      "Chapters",
    ]);
  });

  test("Favorites persist on the cached shelf; volume and chapter menus never open the reader", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.request.post("/api/series/late-edition/progress", { data: { action: "clear" } });
    await page.goto("/");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const card = page.locator('[data-series-slug="late-edition"]');
    await button("Favorites").click();
    await expect(page.getByRole("status")).toContainText("No favorites yet");
    await button("All").click();
    await card.locator("a").click();
    await button("Favorite").click();
    await expect(button("Favorite")).toHaveAttribute("aria-pressed", "true");
    const volume = page.locator(".volume-card");
    const more = volume.locator(".more-btn");
    await more.press("Enter");
    await expect(button("Mark as read")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await page.locator("h1").click();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await button("Mark as read").click();
    await expect(volume).toContainText("✓ Read");
    await more.click();
    await button("Clear progress").click();
    await expect(volume).not.toContainText("✓ Read");
    await page.locator(".chapter-row .more-btn").click();
    await button("Mark as read").click();
    await expect(page.locator(".chapter-row")).toContainText("✓ Read");
    await context.setOffline(true);
    await page.locator(".back-link").click();
    await button("Favorites").click();
    await expect(page.locator(".series-card")).toHaveCount(1);
    await expect(card.getByTestId("unread-badge")).toHaveText(/1/);
    await context.setOffline(false);
    await page.reload();
    await button("Favorites").click();
    await card.locator("a").click();
    await expect(volume).not.toContainText("✓ Read");
    await expect(button("Favorite")).toHaveAttribute("aria-pressed", "true");
    await button("Favorite").click();
    await expect(button("Favorite")).toHaveAttribute("aria-pressed", "false");
  });

  test("Continue Reading merges local turns once per series; confirmed clear purges IndexedDB and both snapshots", async ({
    page,
    context,
  }) => {
    const slug = "kiri-no-machi";
    const first = slug + "/vol-01";
    const second = slug + "/vol-02";
    await setProgress(page, first, 2, 25);
    await setProgress(page, second, 3, 14);
    await page.goto("/");
    const cards = page.locator(`[data-continue-unit^="${slug}/"]`);
    await expect(cards).toHaveCount(1);
    await expect(cards).toHaveAttribute("data-continue-unit", second);
    const series = page.locator(`[data-series-slug="${slug}"]`);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.route("**/progress", (route) =>
      route.request().method() === "PUT" ? route.abort() : route.continue(),
    );
    await series.locator("a").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".volume-link").first().click();
    await expect(page.getByTestId("corner-page-badge")).toHaveText("3 / 25");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("corner-page-badge")).toHaveText("4 / 25");
    await showHud(page);
    await page.getByTestId("reader-back-link").click();
    await expect(page.locator(".volume-card").first()).toContainText("4 / 25");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator(".back-link").click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toHaveAttribute("data-continue-unit", first);
    await series.locator("a").click();
    await button("More").click();
    await button("Mark all as read").click();
    await expect(page.locator(".volume-card.is-completed")).toHaveCount(2);
    expect(await pendingPage(page, first)).toBeUndefined();
    await page.locator(".back-link").click();
    await button("Unread").click();
    await expect(series).toHaveCount(0);
    await button("All").click();
    await series.locator("a").click();
    await button("More").click();
    await expect(button("Mark all as read")).toHaveCount(0);
    page.once("dialog", (dialog) => dialog.dismiss());
    await button("Clear all progress").click();
    await expect(page.locator(".volume-card.is-completed")).toHaveCount(2);
    await button("More").click();
    page.once("dialog", (dialog) => dialog.accept());
    await button("Clear all progress").click();
    await expect(page.locator(".volume-card.is-completed")).toHaveCount(0);
    expect(await pendingPage(page, first)).toBeUndefined();
    await context.setOffline(true);
    await page.locator(".back-link").click();
    await expect(series.getByTestId("unread-badge")).toContainText("2");
    await expect(cards).toHaveCount(0);
    await series.locator("a").click();
    await expect(page.getByTestId("series-primary-cta")).toHaveText("Start Reading");
    await expect(page.locator(".volume-card .mr-progress, .is-completed")).toHaveCount(0);
    await context.setOffline(false);
    await page.reload();
    await expect(page.getByTestId("series-primary-cta")).toHaveText("Start Reading");
    await page.locator(".back-link").click();
    await expect(series.getByTestId("unread-badge")).toContainText("2");
    await expect(cards).toHaveCount(0);
  });

  test("a new reader never inherits or drains the previous reader's offline queue", async ({
    page,
    context,
  }) => {
    const id = "akane-signal/ch-01";
    await setProgress(page, id, 0, 8);
    await openMobileReader(page, id);
    await context.setOffline(true);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => pendingPage(page, id)).toBe(1);
    const writes: string[] = [];
    await context.route("**/api/**", async (route) => {
      const req = route.request();
      if (req.method() === "PUT") {
        writes.push(req.url());
        return route.abort();
      }
      if (req.url().endsWith("/me"))
        return route.fulfill({ json: { email: "second@example.test" } });
      if (req.url().endsWith("/progress"))
        return route.fulfill({ json: { volumeId: id, revision: 0, progress: null } });
      return route.fulfill({ status: 401 });
    });
    await context.setOffline(false);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("mangaroom:reader")))
      .toBe("second@example.test");
    expect(writes).toEqual([]);
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("session expired");
    await expect(page.locator(".series-card")).toHaveCount(0);
  });

  test("a manual clear in another tab invalidates an outstanding local timer", async ({
    page,
    context,
  }) => {
    const id = "akane-signal/ch-01";
    await setProgress(page, id, 2, 8);
    const detail = await context.newPage();
    await detail.addInitScript(() =>
      Reflect.deleteProperty(HTMLElement.prototype, "togglePopover"),
    );
    await detail.goto("/series/akane-signal");
    const row = detail.locator(`[data-unit-id="${id}"]`);
    await expect(row).toContainText("3 / 8");
    await page.clock.install();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openMobileReader(page, id);
    await page.clock.pauseAt(new Date(Date.now() + 5000));
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("corner-page-badge")).toHaveText("4 / 8");
    await row.locator(".more-btn").click();
    await detail.getByRole("button", { name: "Clear progress", exact: true }).click();
    await expect(row).not.toContainText("3 / 8");
    await page.clock.fastForward(500);
    expect(await pendingPage(page, id)).toBeUndefined();
    await page.clock.resume();
    await page.reload();
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
  });

  test("an independent device can clear a clean cached resume and reject a late offline turn", async ({
    page,
    browser,
    baseURL,
  }) => {
    const id = "akane-signal/ch-01";
    const path = "/api/volumes/" + encodeURIComponent(id) + "/progress";
    await setProgress(page, id, 2, 8);
    await openMobileReader(page, id);
    await expect(page.getByTestId("corner-page-badge")).toHaveText("3 / 8");
    const other = await browser.newContext({ baseURL });
    try {
      expect((await other.request.delete(path)).ok()).toBeTruthy();
      await page.reload();
      await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
      await page.context().setOffline(true);
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => pendingPage(page, id)).toBe(1);
      expect((await other.request.delete(path)).ok()).toBeTruthy();
      await page.context().setOffline(false);
      await expect.poll(() => pendingPage(page, id)).toBeUndefined();
      await page.reload();
      await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 8");
      expect(await (await other.request.get(path)).json()).toMatchObject({ progress: null });
    } finally {
      await other.close();
    }
  });

  test("Start opens the first page after finishing all units", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const marked = await page.request.post("/api/series/kiri-no-machi/progress", {
      data: { action: "mark-read" },
    });
    expect(marked.ok()).toBeTruthy();
    await page.goto("/series/kiri-no-machi");
    const start = page.getByTestId("series-primary-cta");
    await expect(start).toHaveText("Start");
    await start.click();
    await expect(page.getByTestId("corner-page-badge")).toHaveText("1 / 25");
  });

  test("a shared chapter pack survives removal queued behind another tab's download", async ({
    page,
    context,
  }) => {
    const series = "akane-signal";
    await page.goto("/series/" + series);
    await page.locator('[data-download-unit="akane-signal/ch-01"]').click();
    const remove = page.locator('[data-remove-unit="akane-signal/ch-01"]');
    await expect(remove).toBeVisible();
    const cache = await context.newPage();
    await cache.goto("/cache");
    const first = cache.locator('[data-cache-unit="akane-signal/ch-01"]');
    await expect(first.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/manifest.json", async (route) => {
      await gate;
      await route.continue();
    });
    const requested = page.waitForRequest("**/manifest.json");
    await page.locator('[data-download-unit="akane-signal/ch-02"]').click();
    await requested;
    await expect(remove).toBeDisabled();
    await first.getByRole("button", { name: "Remove", exact: true }).click();
    release();
    await expect(first.getByRole("button", { name: "Download", exact: true })).toBeVisible();
    await expect(page.locator('[data-remove-unit="akane-signal/ch-02"]')).toBeVisible();
    await context.setOffline(true);
    await page.locator('[data-unit-id="akane-signal/ch-02"] a').click();
    await expect(page.getByTestId("spread-canvas").locator("img").first()).toBeVisible();
  });

  test("a replaced pack cannot displace a saved unit; a removed title stays removable in Storage", async ({
    page,
    context,
  }) => {
    const id = "kiri-no-machi/vol-01";
    await page.goto("/series/kiri-no-machi");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.locator(`[data-download-unit="${id}"]`).click();
    await expect(page.locator(`[data-remove-unit="${id}"]`)).toBeVisible();
    await page.route("**/manifest.json", async (route) => {
      const response = await route.fetch();
      const manifest = await response.json();
      manifest.pages[0].pack = "pack-new.bin";
      await route.fulfill({ json: manifest });
    });
    await page.locator('[data-download-unit="kiri-no-machi/vol-02"]').click();
    await expect(page.getByRole("alert")).toContainText("edition has changed");
    await context.setOffline(true);
    await page.locator(".volume-link").first().click();
    await expect(page.getByTestId("spread-canvas").locator("img").first()).toBeVisible();
    await context.setOffline(false);
    await context.route("**/api/library", async (route) => {
      const data = await (await route.fetch()).json();
      data.series = [];
      await route.fulfill({ json: data });
    });
    await page.goto("/cache");
    const orphan = page.locator(`[data-cache-unit="${id}"]`);
    await expect(orphan).toContainText("Kiri");
    await orphan.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByTestId("offline-count")).toHaveText("0");
    await expect(orphan).toHaveCount(0);
  });

  test("reader page turners persist, capture gamepad overrides and scroll vertically", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const pad = {
        id: "Mini (Vendor: 1234 Product: 5678)",
        index: 0,
        connected: true,
        axes: [],
        buttons: Array.from({ length: 6 }, () => ({ pressed: false, value: 0 })),
      };
      Object.defineProperty(navigator, "getGamepads", { value: () => [pad] });
    });
    const press = (index: number) =>
      page.evaluate(async (index) => {
        const button = navigator.getGamepads()[0]!.buttons[index];
        Object.assign(button, { pressed: true });
        await new Promise(requestAnimationFrame);
        Object.assign(button, { pressed: false });
        await new Promise(requestAnimationFrame);
      }, index);
    await setProgress(page, "akane-signal/ch-01", 0, 8);
    await openMobileReader(page, "akane-signal/ch-01");
    const canvas = page.getByTestId("spread-canvas");
    const dialog = page.getByRole("dialog", { name: "Controller / Page Turner" });
    const configure = page.getByRole("button", { name: "Configure" });
    const bind = (name: string) =>
      dialog.getByRole("region", { name }).getByRole("button", { name: "Bind" }).click();
    const done = async () => {
      await dialog.getByRole("button", { name: "Done" }).click();
      await page.getByTestId("close-settings").click();
      await expect(page.getByTestId("settings-sheet")).toBeHidden();
    };
    await openSettings(page);
    await configure.click();
    await expect(dialog.getByText("Mini", { exact: true })).toBeVisible();
    await bind("Next page");
    await page.keyboard.press("k");
    await bind("Previous page");
    await page.keyboard.press("j");
    await done();
    await page.keyboard.press("k");
    await expect(canvas).toHaveAttribute("data-slot-pages", "1");
    await page.keyboard.press("j");
    await expect(canvas).toHaveAttribute("data-slot-pages", "0");
    await page.reload();
    await expect(canvas).toHaveAttribute("data-slot-pages", "0");
    await page.keyboard.press("k");
    await expect(canvas).toHaveAttribute("data-slot-pages", "1");
    await press(0);
    await expect(canvas).toHaveAttribute("data-slot-pages", "2");
    await openSettings(page);
    await configure.click();
    await bind("Previous page");
    await press(0);
    await expect(dialog.getByRole("region", { name: "Previous page" })).toContainText("A (Btn 0)");
    await bind("Previous page");
    await page.keyboard.press("ArrowLeft");
    await done();
    await press(0);
    await expect(canvas).toHaveAttribute("data-slot-pages", "1");
    await page.keyboard.press("ArrowLeft");
    await expect(canvas).toHaveAttribute("data-slot-pages", "0");
    await openSettings(page);
    await press(5);
    await page.keyboard.press("k");
    await expect(canvas).toHaveAttribute("data-slot-pages", "0");
    await page.getByTestId("layout-vertical").click();
    await page.getByTestId("close-settings").click();
    await expect(page.getByTestId("settings-sheet")).toBeHidden();
    const stage = page.getByTestId("vertical-stage");
    await press(5);
    await expect
      .poll(() => stage.evaluate((el) => el.scrollTop / el.clientHeight))
      .toBeCloseTo(0.85, 1);
  });

  test("language updates shelf, detail and settings in place and survives reload", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const language = page.getByTestId("language-toggle");
    await expect(page.locator("h1")).toHaveText("Library");
    await language.click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.locator("h1")).toHaveText("书架");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByTestId("shelf-search")).toHaveAttribute("placeholder", "搜索书名或作者");
    await page.locator('[data-series-slug="akane-signal"] .series-link').click();
    await expect(page.locator("#units-heading")).toHaveText("章节");
    await language.click();
    await expect(page.locator("#units-heading")).toHaveText("Chapters");
    await language.click();
    await expect(page.getByTestId("unit-sort")).toContainText("正序");
    await page.getByTestId("series-primary-cta").click();
    await expect(page.locator("img.page-image").first()).toBeVisible();
    await openSettings(page);
    const headings = page.getByTestId("settings-sheet").locator("h3");
    await expect(headings).toHaveText(["排版", "操作", "显示"]);
    await page.getByTestId("reader-language").click();
    await expect(headings).toHaveText(["Layout", "Controls", "Display"]);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.locator("img.page-image").first()).toBeVisible();
    await openSettings(page);
    await expect(headings).toHaveText(["Layout", "Controls", "Display"]);
  });
});
