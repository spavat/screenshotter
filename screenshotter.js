const { chromium } = require("playwright-core");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const {
	MODE, TEST_WAIT_MS, normalizeUrl, readUrls, screenshotPath, printTestReport,
} = require("./common");

const DEBUG_PORT = 9222;

// Launch Chromium if it isn't already listening on the debug port
async function ensureChromium() {
	let browser;
	try {
		// Already running with the debug port? Just connect.
		browser = await chromium.connectOverCDP(`http://localhost:${DEBUG_PORT}`);
		return { browser, child: null };
	} catch {
		// Not running: launch it with our regular profile
	}

	const child = spawn("chromium", [
		`--remote-debugging-port=${DEBUG_PORT}`,
		"--user-data-dir=" + path.join(process.env.HOME, ".config/chromium"),
	], { detached: false, stdio: "ignore" });

	// Poll until the debug port answers
	for (let i = 0; i < 30; i++) {
		try {
			browser = await chromium.connectOverCDP(`http://localhost:${DEBUG_PORT}`);
			return { browser, child };
		} catch {
			await new Promise(r => setTimeout(r, 500));
		}
	}
	throw new Error("Chromium did not start (is 'chromium' in your PATH?)");
}

// Full-page screenshots normally keep the window height, so anything sized to
// the window (100vh, fixed backgrounds) only covers the top. Temporarily make
// the window as tall as the page, then restore the real window size.
async function screenshotStretched(page, file) {
	const cdp = await page.context().newCDPSession(page);
	try {
		const { width, height } = await page.evaluate(() => ({
			width: window.innerWidth,
			height: document.documentElement.scrollHeight,
		}));
		await cdp.send("Emulation.setDeviceMetricsOverride", {
			width, height, deviceScaleFactor: 0, mobile: false,
		});
		await page.waitForTimeout(500); // let the page re-layout
		// Capture via CDP: page.screenshot() would re-apply its own viewport
		const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
		fs.writeFileSync(file, Buffer.from(data, "base64"));
	} finally {
		await cdp.send("Emulation.clearDeviceMetricsOverride");
		await cdp.detach();
	}
}

// Open every URL and report the ones that ended up somewhere else
// (usually a login page, meaning you need to log in manually first)
async function testRedirects(context, urls) {
	const redirected = [];
	const failed = [];

	for (const { url, wait } of urls) {
		const page = await context.newPage();
		try {
			await page.goto(url, { waitUntil: "load", timeout: 30000 });
			// JS redirects (e.g. SPA auth checks) usually fire once the page's
			// requests settle; cap the wait for pages that never go idle
			await page.waitForLoadState("networkidle", { timeout: TEST_WAIT_MS }).catch(() => { });
			await page.waitForTimeout(wait);
			const finalUrl = page.url();
			if (normalizeUrl(finalUrl) !== normalizeUrl(url)) {
				redirected.push({ url, finalUrl });
				console.log(`↪ ${url} → ${finalUrl}`);
			} else {
				console.log(`✓ ${url}`);
			}
		} catch (err) {
			failed.push({ url, error: err.message.split("\n")[0] });
			console.error(`✗ ${url}: ${err.message}`);
		} finally {
			await page.close();
		}
	}

	printTestReport(urls.length, redirected, failed, "Chromium");
}

async function main() {
	const urls = readUrls();

	const { browser, child } = await ensureChromium();
	const context = browser.contexts()[0];
	// Each URL gets its own tab, so a failed navigation that is
	// still in flight can't interrupt the next URL. Keep one tab open so closing
	// the per-URL tabs never closes the last window (which would quit Chromium).
	if (!context.pages().length) await context.newPage();

	if (MODE === "test") {
		await testRedirects(context, urls);
		await browser.close(); // disconnect only
		return;
	}

	for (const { url, wait, stretch } of urls) {
		const page = await context.newPage();
		try {
			await page.goto(url, { waitUntil: "load", timeout: 30000 });
			// Give the page a chance to settle, but don't fail on sites that
			// never go network-idle (polling, websockets, analytics...)
			await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => { });
			await page.waitForTimeout(wait);
			const file = screenshotPath(url);
			if (stretch) await screenshotStretched(page, file);
			else await page.screenshot({ path: file, fullPage: true });
			console.log(`✓ ${url} → ${file}`);
		} catch (err) {
			console.error(`✗ ${url}: ${err.message}`);
		} finally {
			await page.close();
		}
	}

	await browser.close(); // disconnect only
	// Uncomment to close Chromium automatically when done:
	// child?.kill();
}

main();