import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { injectWallet, placeholderPng } from "./wallet";

const SHOTS = new URL("../../docs/screenshots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
// receipt #2 on Sepolia: creator-test's licence #4 paid by the brand's Altana escrow
const KNOWN_SETTLE = "0x45cbef384d0553c70effa1e4ad2bef03e9a9c5efe9a64e4da46fcfc266d3dc50";
const RENDER_LICENCE = process.env.E2E_RENDER_LICENCE ?? "4";
// licence #9: synthetic Asha, 0.02 per image, video allowed at 3x (licence data document)
const VIDEO_LICENCE = process.env.E2E_VIDEO_LICENCE ?? "9";

async function connectAndSignIn(page: Page) {
  await page.goto("/dashboard");
  await page.getByTestId("connect-card").getByTestId("connect-injected").click();
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("signed-in")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test("landing page is the same for everyone and opens the app", async ({ page }) => {
  await injectWallet(page, "USER_PRIVATE_KEY");
  await page.goto("/");
  await expect(page.getByTestId("landing")).toContainText("YOUR TERMS");
  // sections reveal on scroll: scroll through once, then back to the top
  for (let y = 0; y < 6000; y += 400) { await page.mouse.wheel(0, 400); await page.waitForTimeout(120); }
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}landing.png`, fullPage: true });
  await page.getByTestId("open-app").scrollIntoViewIfNeeded();
  await page.getByTestId("open-app").click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId("connect-card")).toBeVisible();
});

test("creators page lists the author and the synthetic creators with live licences", async ({ page }) => {
  await page.goto("/creators");
  const list = page.getByTestId("creators");
  for (const n of ["Rohit Shukla", "Asha", "Maya Lindqvist"]) await expect(list.locator(`[data-creator="${n}"]`)).toContainText("Open to requests");
  await expect(list.locator('[data-creator="Asha"]')).toContainText("Synthetic · AI-generated");
  await expect(list.locator('[data-creator="Rohit Shukla"]')).toContainText("own photo, with consent");
  await page.screenshot({ path: `${SHOTS}creators.png`, fullPage: true });
});

test("anonymous bot is refused before any 402", async ({ page }) => {
  await page.goto("/dashboard");
  await page.getByTestId("anon").click();
  const r = page.getByTestId("anon-result");
  await expect(r).toContainText("refused 403");
  await expect(r).toContainText("unverified_agent");
  await expect(r).toContainText("no 402 issued");
  await expect(r.locator('[data-step="self"]')).toHaveAttribute("data-state", "fail");
});

test("creator tab shows earnings and licences from the chain (read-only)", async ({ page }) => {
  await injectWallet(page, "CREATOR_TEST_PRIVATE_KEY");
  await connectAndSignIn(page);
  await expect(page.getByTestId("creator-tab")).toBeVisible();
  await expect(page.getByTestId("licences")).toContainText("Licence #4");
  await expect(page.getByTestId("earned")).not.toHaveText("0 USDC");
  await page.screenshot({ path: `${SHOTS}creator-tab.png`, fullPage: true });
});

test("verify page finds a receipt by settle tx and by renderHash", async ({ page }) => {
  await page.goto(`/verify?q=${KNOWN_SETTLE}`);
  const r = page.getByTestId("verify-result");
  await expect(r).toContainText("#4");
  await expect(r).toContainText("attribution tag verified");
  await expect(page.getByTestId("verify-label")).toHaveText("paid by brand");
  const renderHash = (await page.getByTestId("verify-renderhash").textContent())!.trim();
  await page.goto(`/verify?q=${renderHash}`);
  await expect(page.getByTestId("verify-result")).toContainText(KNOWN_SETTLE.slice(0, 6));
  await page.screenshot({ path: `${SHOTS}verify.png`, fullPage: true });
});

test("brand tab: managed agent with Self ID, ERC-8004, live session, budget, labelled receipts", async ({ page }) => {
  await injectWallet(page, "USER_PRIVATE_KEY", { altanaAdminKeyName: "BRAND_ALTANA_ADMIN_KEY" });
  await connectAndSignIn(page);
  await page.getByTestId("tab-brand").click();
  await expect(page.getByTestId("altana-address")).toContainText("0xe17446C4bF00c53E961B1Cfbd3115f263282eecC");
  await expect(page.getByTestId("self-status")).toContainText("Self agent #269");
  await expect(page.getByTestId("erc8004-status")).toContainText("#1231");
  await expect(page.getByTestId("session-live")).toContainText("FaceprintRegistry.pay");
  await expect(page.getByTestId("budget")).toContainText(/of 0\.2 USDC/);
  await expect(page.getByTestId("receipts")).toContainText("paid by brand");
  // the brief: licence cards, not a raw licence number; revoked ones greyed and not selectable
  await expect(page.getByTestId("render-licence")).toHaveCount(0);
  await expect(page.getByTestId("request-render")).toBeDisabled();
  const picker = page.getByTestId("licence-picker");
  await expect(picker.locator(`[data-licence-card="${VIDEO_LICENCE}"]`)).toContainText("0.06 USDC (×3)");
  await expect(picker.locator(`[data-licence-card="${VIDEO_LICENCE}"]`)).toContainText("Never for: alcohol, medical claims, politics");
  await expect(picker.locator('[data-licence-card="4"]')).toContainText("images only");
  const revoked = picker.locator('[data-state="revoked"]').first();
  await expect(revoked).toContainText("Revoked by the creator");
  await expect(revoked.getByRole("button")).toHaveCount(0);
  await page.getByTestId(`use-licence-${VIDEO_LICENCE}`).click();
  await expect(page.getByTestId("licence-summary")).toContainText(/Licensing Asha's face under licence #9: 0\.02 USDC per image, video 0\.06 USDC, no alcohol \/ medical claims \/ politics, expires \d+ \w+ \d{4}\./);
  await expect(page.getByTestId("request-render")).toBeEnabled();
  // the format menu says image or video, the shape, and the price
  const fmt = page.getByTestId("render-format");
  await expect(fmt.locator('option[value="9:16"]')).toHaveText("Image · portrait 9:16 · 0.02 USDC");
  await expect(fmt.locator('option[value="1:1"]')).toHaveText("Image · square 1:1 · 0.02 USDC");
  await expect(fmt.locator('option[value="16:9"]')).toHaveText("Image · landscape 16:9 · 0.02 USDC");
  await expect(fmt.locator('option[value="video"]')).toHaveText("Video · portrait 9:16, 4 s · 0.06 USDC (image price ×3)");
  await page.getByTestId("quote-revoke").click();
  await expect(page.getByTestId("quote")).toContainText(/Revoke costs about [0-9.]+ CELO/);
  await page.screenshot({ path: `${SHOTS}brand-tab.png`, fullPage: true });
});

test("creator: create licence, consent + upload a synthetic photo, revoke deletes it", async ({ page }) => {
  test.skip(!process.env.E2E_SEND, "sends Sepolia transactions: run with E2E_SEND=1");
  await injectWallet(page, "CREATOR_TEST_PRIVATE_KEY");
  await connectAndSignIn(page);
  await expect(page.getByTestId("creator-tab")).toBeVisible();
  await page.getByTestId("price").fill("0.01");
  await page.getByTestId("cap").fill("5");
  await page.getByTestId("days").fill("2");
  await page.getByTestId("create-licence").click();
  await expect(page.getByTestId("last-result")).toContainText(/Licence #\d+ registered \(attribution tag verified\)/, { timeout: 120_000 });
  const id = /#(\d+)/.exec((await page.getByTestId("last-result").textContent())!)![1]!;

  const panel = page.getByTestId("photos-panel");
  await expect(page.getByTestId("terms")).toContainText("I license my likeness");
  await expect(page.getByTestId("upload")).toBeDisabled();
  await page.getByTestId("files").setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: await placeholderPng() });
  await expect(page.getByTestId("upload")).toBeDisabled(); // no consent yet
  await page.getByTestId("consent").check();
  await page.getByTestId("upload").click();
  await expect(page.getByTestId("upload-result")).toContainText("Uploaded 1 photo(s)");
  await expect(panel.locator(".thumbs img")).toHaveCount(1);
  await expect(page.getByTestId(`photos-${id}`)).toHaveText("1");
  await page.screenshot({ path: `${SHOTS}creator-tab.png`, fullPage: true });

  page.once("dialog", (d) => d.accept());
  await page.getByTestId(`revoke-${id}`).click();
  await expect(page.getByTestId("last-result")).toContainText(`Licence #${id} revoked. Reference photos deleted: 1.`, { timeout: 120_000 });
  await expect(page.locator(`[data-licence="${id}"]`)).toContainText("revoked");
  await expect(page.getByTestId(`photos-${id}`)).toHaveText("0");
});

test("brand tab without the admin key in this browser still shows the Altana wallet the session pays from", async ({ page }) => {
  await injectWallet(page, "USER_PRIVATE_KEY");
  await connectAndSignIn(page);
  await page.getByTestId("tab-brand").click();
  await expect(page.getByTestId("altana-address")).toContainText("0xe17446C4bF00c53E961B1Cfbd3115f263282eecC");
  await expect(page.getByTestId("altana-balance")).toContainText(/USDC · [0-9.]+ CELO/);
  await expect(page.getByTestId("altana-no-key")).toContainText("admin key isn't in this browser");
  await expect(page.getByTestId("revoke-session")).toBeDisabled();
});

test("brand: request a render, live steps, paid by brand", async ({ page }) => {
  test.skip(!process.env.E2E_RENDER, "pays from the Altana session on Sepolia: run with E2E_RENDER=1");
  await injectWallet(page, "USER_PRIVATE_KEY", { altanaAdminKeyName: "BRAND_ALTANA_ADMIN_KEY" });
  await connectAndSignIn(page);
  await page.getByTestId("tab-brand").click();
  await page.getByTestId(`use-licence-${RENDER_LICENCE}`).click();
  await page.getByTestId("request-render").click();
  const steps = page.getByTestId("steps");
  for (const s of ["self", "quote", "pay", "render", "receipt"]) await expect(steps.locator(`[data-step="${s}"]`)).toHaveAttribute("data-state", "ok", { timeout: 180_000 });
  await expect(page.getByTestId("render-label")).toHaveText(/^(paid by brand|self-paid)$/);
  await page.screenshot({ path: `${SHOTS}brand-render.png`, fullPage: true });
});

test("creators page shows each licence's video terms", async ({ page }) => {
  await page.goto("/creators");
  await expect(page.getByTestId(`video-price-${VIDEO_LICENCE}`)).toContainText("0.06 USDC (×3)");
});

test("brand: request a video, live steps incl. generating video, labelled clip, verifiable by its renderHash", async ({ page }) => {
  test.skip(!process.env.E2E_VIDEO, "pays 0.06 test USDC from the Altana session on Sepolia: run with E2E_VIDEO=1");
  await injectWallet(page, "USER_PRIVATE_KEY", { altanaAdminKeyName: "BRAND_ALTANA_ADMIN_KEY" });
  await connectAndSignIn(page);
  await page.getByTestId("tab-brand").click();
  await page.getByTestId(`use-licence-${VIDEO_LICENCE}`).click();
  await page.getByTestId("render-format").selectOption("video");
  await expect(page.getByTestId("render-price")).toContainText("0.06 USDC = 0.02 USDC × 3");
  await page.getByTestId("request-render").click();
  const steps = page.getByTestId("steps");
  for (const s of ["self", "quote", "pay", "render", "video", "receipt"]) await expect(steps.locator(`[data-step="${s}"]`)).toHaveAttribute("data-state", "ok", { timeout: 180_000 });
  await expect(page.getByTestId("render-video")).toContainText("AI-generated · licensed likeness");
  await expect(page.getByTestId("render-label")).toHaveText(/^(paid by brand|self-paid)$/);
  await page.screenshot({ path: `${SHOTS}brand-video.png`, fullPage: true });
  const renderHash = (await page.getByTestId("render-result").locator('a[href^="/verify?q="]').getAttribute("href"))!.split("=")[1]!;
  // the receipt is indexed a few seconds after settlement: reload until the verify page finds it
  await expect(async () => {
    await page.goto(`/verify?q=${renderHash}`);
    await expect(page.getByTestId("verify-media")).toContainText("AI-generated · licensed likeness", { timeout: 5_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByTestId("verify-result")).toContainText("video, 9:16, 4 s");
  await page.screenshot({ path: `${SHOTS}verify-video.png`, fullPage: true });
});

test("brand: over the daily cap, the account blocks the agent's pay", async ({ page }) => {
  test.skip(!process.env.E2E_OVERCAP, "run with E2E_OVERCAP=1 once today's session cap is spent");
  await injectWallet(page, "USER_PRIVATE_KEY", { altanaAdminKeyName: "BRAND_ALTANA_ADMIN_KEY" });
  await connectAndSignIn(page);
  await page.getByTestId("tab-brand").click();
  await expect(page.getByTestId("budget")).toContainText(/USDC of 0\.2 USDC/);
  await page.getByTestId(`use-licence-${RENDER_LICENCE}`).click();
  await page.getByTestId("request-render").click();
  const steps = page.getByTestId("steps");
  await expect(steps.locator('[data-step="self"]')).toHaveAttribute("data-state", "ok", { timeout: 120_000 });
  await expect(steps.locator('[data-step="quote"]')).toHaveAttribute("data-state", "ok");
  await expect(steps.locator('[data-step="pay"]')).toHaveAttribute("data-state", "fail", { timeout: 180_000 });
  await expect(steps.locator('[data-step="render"]')).toHaveAttribute("data-state", "idle");
  await page.getByTestId("render-error").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}brand-overcap.png`, fullPage: true });
});
