const { chromium } = require("playwright-core");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const URL_FILE = "urls.txt";
const OUT_DIR = "shots";
const DEBUG_PORT = 9222;
const TEST_WAIT_MS = 3000; // max extra wait in test mode to catch JS redirects

// Usage: node screenshotter.js [mode=test]
const MODE = (process.argv.find(a => /^(--)?mode=/.test(a)) ?? "mode=shot").split("=")[1];

// Reduce a URL to host + path so harmless differences (http→https, www.,
// trailing slash, query string, #hash) don't count as a redirect
function normalizeUrl(u) {
	const { hostname, pathname } = new URL(u);
	return hostname.replace(/^www\./, "") + pathname.replace(/\/+$/, "");
}

// Parse a urls.txt line: "<url> [key=value ...]", e.g. "https://x.com wait=3000"
//   wait     extra ms to wait after the page has loaded
//   stretch  resize the viewport to the full page height before the screenshot
//            (for backgrounds sized to the window, i.e. 100vh / fixed)
function parseLine(line) {
	const [url, ...params] = line.split(/\s+/);
	const opts = { url, wait: 0, stretch: false };
	for (const p of params) {
		const [key, value] = p.split("=");
		if (key === "wait" && /^\d+$/.test(value)) opts.wait = Number(value);
		else if (key === "stretch" && value === undefined) opts.stretch = true;
		else console.warn(`⚠ ${url}: ignoring unknown param "${p}"`);
	}
	return opts;
}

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

	console.log(`\n${urls.length - redirected.length - failed.length}/${urls.length} OK`);
	if (redirected.length) {
		console.log(`\nRedirected (${redirected.length}) — log in manually in Chromium, then re-run:`);
		for (const r of redirected) console.log(`  ${r.url}\n    → ${r.finalUrl}`);
	}
	if (failed.length) {
		console.log(`\nFailed to load (${failed.length}):`);
		for (const f of failed) console.log(`  ${f.url}\n    ${f.error}`);
	}
}

async function main() {
	const urls = fs
		.readFileSync(URL_FILE, "utf8")
		.split("\n")
		.map(l => l.trim())
		.filter(l => l && !l.startsWith("#"))
		.map(parseLine);

	fs.mkdirSync(OUT_DIR, { recursive: true });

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
			const name = new URL(url).hostname.replace(/[^\w.-]/g, "_");
			const file = path.join(OUT_DIR, `${new Date().toISOString().slice(0, 10)}_${name}.png`);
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