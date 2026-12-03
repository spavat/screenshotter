// Firefox version: drives your everyday Firefox (and its logins) through
// Puppeteer over WebDriver BiDi. Firefox must be started with remote debugging
// on; if it isn't running, this script starts it for you.
const puppeteer = require("puppeteer-core");
const { spawn } = require("child_process");
const {
	MODE, TEST_WAIT_MS, normalizeUrl, readUrls, screenshotPath, sleep, printTestReport,
} = require("./common");

// Not 9222, so Firefox and the Chromium version can run at the same time
const DEBUG_PORT = Number(process.env.FIREFOX_PORT ?? 9223);
const FIREFOX_BIN = process.env.FIREFOX_BIN ?? "firefox-devedition";

const connect = () => puppeteer.connect({
	browserWSEndpoint: `ws://127.0.0.1:${DEBUG_PORT}/session`,
	protocol: "webDriverBiDi",
	defaultViewport: null, // keep the real window size
});

// Connect to Firefox, launching it first if it isn't listening on the port
async function ensureFirefox() {
	try {
		return await connect();
	} catch {
		// Not running with remote debugging: launch it
	}

	// Detached: Firefox is your main browser, it must survive this script
	const child = spawn(FIREFOX_BIN, ["--remote-debugging-port", String(DEBUG_PORT)], {
		detached: true, stdio: "ignore",
	});
	let exited = false, spawnError = null;
	child.on("exit", () => { exited = true; });
	child.on("error", err => { spawnError = err; });
	child.unref();

	// Poll until the debug port answers (session restore can take a while)
	for (let i = 0; i < 60; i++) {
		await sleep(500);
		if (spawnError) throw new Error(`Could not start '${FIREFOX_BIN}': ${spawnError.message} (set FIREFOX_BIN?)`);
		try {
			return await connect();
		} catch {
			// A new process that quits right away handed the URL to an already
			// running Firefox, which was started without remote debugging
			if (exited) throw new Error(
				"Firefox is already running without remote debugging.\n" +
				`Close it, then re-run (or start it yourself: ${FIREFOX_BIN} --remote-debugging-port ${DEBUG_PORT})`);
		}
	}
	throw new Error("Firefox did not open its remote debugging port");
}

// Full-page screenshots keep the window height, so anything sized to the
// window (100vh, fixed backgrounds) only covers the top. Temporarily make the
// viewport as tall as the page, then restore the real window size.
async function screenshotStretched(page, file) {
	try {
		const { width, height } = await page.evaluate(() => ({
			width: window.innerWidth,
			height: document.documentElement.scrollHeight,
		}));
		await page.setViewport({ width, height });
		await sleep(500); // let the page re-layout
		await page.screenshot({ path: file });
	} finally {
		await page.setViewport(null);
	}
}

// Load a page and give it a chance to settle, without failing on sites that
// never go network-idle (polling, websockets, analytics...)
async function load(page, url, idleTimeout, wait) {
	try {
		await page.goto(url, { waitUntil: "load", timeout: 30000 });
	} catch (err) {
		// Firefox fails the navigation when the page redirects before it has
		// loaded (http→https, login redirects...). Not an error for us: wait
		// for wherever we landed to finish loading instead.
		if (!/interrupted an unfinished navigation/.test(err.message)) throw err;
		await page.waitForFunction(() => document.readyState === "complete", { timeout: 30000 });
	}
	await page.waitForNetworkIdle({ idleTime: 500, timeout: idleTimeout }).catch(() => { });
	await sleep(wait);
}

// Open every URL and report the ones that ended up somewhere else
// (usually a login page, meaning you need to log in manually first)
async function testRedirects(browser, urls) {
	const redirected = [];
	const failed = [];

	for (const { url, wait } of urls) {
		const page = await browser.newPage();
		try {
			await load(page, url, TEST_WAIT_MS, wait);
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

	printTestReport(urls.length, redirected, failed, "Firefox");
}

async function main() {
	const urls = readUrls();
	const browser = await ensureFirefox();

	try {
		if (MODE === "test") {
			await testRedirects(browser, urls);
			return;
		}

		// Each URL gets its own tab, so a failed navigation still in flight
		// can't interrupt the next URL. Your existing tabs are left alone.
		for (const { url, wait, stretch } of urls) {
			const page = await browser.newPage();
			try {
				await load(page, url, 5000, wait);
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
	} finally {
		// Disconnect only: browser.close() would quit your Firefox
		await browser.disconnect();
	}
}

main().catch(err => {
	console.error(err.message);
	process.exit(1);
});
