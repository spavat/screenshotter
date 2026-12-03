// Shared by the Chromium (Playwright) and Firefox (Puppeteer) versions
const fs = require("fs");
const path = require("path");

const URL_FILE = "urls.txt";
const OUT_DIR = "shots";
const TEST_WAIT_MS = 3000; // max extra wait in test mode to catch JS redirects

// Usage: node <script> [mode=test]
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

function readUrls() {
	return fs
		.readFileSync(URL_FILE, "utf8")
		.split("\n")
		.map(l => l.trim())
		.filter(l => l && !l.startsWith("#"))
		.map(parseLine);
}

function screenshotPath(url) {
	fs.mkdirSync(OUT_DIR, { recursive: true });
	const name = new URL(url).hostname.replace(/[^\w.-]/g, "_");
	return path.join(OUT_DIR, `${new Date().toISOString().slice(0, 10)}_${name}.png`);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Print the summary of a test run
function printTestReport(total, redirected, failed, browserName) {
	console.log(`\n${total - redirected.length - failed.length}/${total} OK`);
	if (redirected.length) {
		console.log(`\nRedirected (${redirected.length}) — log in manually in ${browserName}, then re-run:`);
		for (const r of redirected) console.log(`  ${r.url}\n    → ${r.finalUrl}`);
	}
	if (failed.length) {
		console.log(`\nFailed to load (${failed.length}):`);
		for (const f of failed) console.log(`  ${f.url}\n    ${f.error}`);
	}
}

module.exports = {
	MODE, TEST_WAIT_MS, normalizeUrl, readUrls, screenshotPath, sleep, printTestReport,
};
