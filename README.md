# screenshotter

Takes full-page screenshots of a list of URLs, using **your own browser
profile**, so pages that need a login come out as you see them.

Two versions do the same job:

| Command | Browser | Library | Debug port |
|---|---|---|---|
| `npm run chromium` | Chromium (`~/.config/chromium`) | Playwright, over CDP | 9222 |
| `npm run firefox` | Firefox Developer Edition (default profile) | Puppeteer, over WebDriver BiDi | 9223 |

## Usage

```bash
npm install
npm run firefox                  # screenshots → shots/YYYY-MM-DD_<host>.png
npm run firefox -- mode=test     # only check which URLs redirect (e.g. to a login page)
```

Same for `chromium`. Run `mode=test` first: any URL reported as redirected
needs a manual login in that browser, then re-run.

The browser must have its debug port open. If it isn't running, the script
starts it with the flag. If it is already running without the flag, close it
first. The browser stays open after the script ends.

## urls.txt

One URL per line, with optional parameters. Lines starting with `#` are comments.

```
# Section title
https://example.com/profile
https://example.org/account wait=3000    # wait 3 s more after load
https://example.net/dashboard stretch    # for 100vh / fixed backgrounds
```

- `wait=<ms>`: extra wait after the page has loaded.
- `stretch`: make the viewport as tall as the page before the screenshot, so
  backgrounds sized to the window cover the whole capture.

## Files

- `screenshotter.js`: Chromium version.
- `screenshotter-firefox.js`: Firefox version.
- `common.js`: shared code (reading `urls.txt`, redirect check, file names, test report).

Firefox settings: `FIREFOX_BIN` (default `firefox-devedition`) and
`FIREFOX_PORT` (default `9223`).

## Why Firefox needs Puppeteer

Playwright attaches to a running browser only over CDP, and Firefox doesn't
support CDP. Puppeteer can attach to a running Firefox over WebDriver BiDi, so
the screenshots use your everyday profile. That matters for sites that allow
only one active session.

## Caveats

- **Sites can tell the browser is automated.** While the debug port is open,
  Firefox sets `navigator.webdriver = true` on every page, even with no script
  connected. Cloudflare checks may fail. Workaround: pass the check in a normal
  Firefox session first, then restart with the port and run the script soon
  after, while the clearance cookie is still valid.
- **Open the port only when you need it.** It listens only on localhost and
  web pages can't use it, but any local program can connect to it without a
  password and control your logged-in browser.
- **The script only disconnects.** It never closes your browser (in Chromium,
  `child?.kill()` at the end of the script can be uncommented to close it).
- **Very tall pages may fail in Firefox**, because of its screenshot size limit.
