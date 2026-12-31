# Receips

An installable web app that saves shopping receipts to a Google spreadsheet. Send a photo, a screenshot, a short video or a PDF of a receipt: Claude reads it, sorts the products into categories, and the app writes them to the spreadsheet in lei and euro and shows statistics. A purchase without a receipt can be typed in ("taxi 30 lei") or added from a payment screenshot.

Subscriptions and donations have a page of their own: what they cost a month and a year, what is charged next, and which charges have not been confirmed. The spreadsheet script can send an e-mail before a charge: add a daily time trigger for `sendReminders` in the script editor.

Everything is personal: the app works with your own Claude API key and your own spreadsheet. The key, the script address and the access code are kept only in the browser of your device. There is no server in between.

- `index.html`, `css/`, `js/`, `sw.js`: the app, plain JavaScript without a build step
- `apps-script/Code.gs`: the script that lives in the spreadsheet and is deployed as a web app
- `npm test`: tests; `node tools/stamp-sw.mjs`: run after any change to the app files
- Fonts: Manrope (SIL Open Font License). Icons: Tabler Icons (MIT)
