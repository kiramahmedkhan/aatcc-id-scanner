# AATCC AUST Student Chapter · ID Card Scanner

A mobile-first web app for scanning member QR codes, looking up the member, and writing numeric `1` to the matching `Status` cell. The static page runs on a normal HTTPS host so the browser can request camera access. Apps Script handles authentication and spreadsheet changes; browser code never receives the spreadsheet ID. The connection uses a form post and a one-use message nonce, so it does not need cross-origin fetch access.

## Set up the spreadsheet

Put these exact headers in row 1 of the member sheet (other columns may be present):

| Membership ID | Name | Joined on | Status |
| --- | --- | --- | --- |

Keep Membership IDs stored as text if they can start with zero. The scanner matches the displayed cell text exactly after trimming spaces. Duplicate Membership IDs are rejected. A successful scan changes the matching Status cell to the number `1`.

## Create and configure the Apps Script project

1. Open [script.google.com](https://script.google.com/) and create a standalone project.
2. Replace the contents of `Code.gs` with this repository's `Code.gs`. No HTML file is needed in the Apps Script project.
3. In **Project Settings → Script Properties**, add:

   | Property | Value |
   | --- | --- |
   | `ADMIN_USER_ID` | `admin46aatcc` |
   | `ADMIN_PASSWORD` | `let-me-in` |
   | `SPREADSHEET_ID` | *(leave unset until you choose the spreadsheet)* |
   | `SHEET_NAME` | *(optional; leave blank to use the first tab)* |

   The spreadsheet ID is the text between `/d/` and `/edit` in its URL. Set `SHEET_NAME` to the tab name if the member register is not the first tab. Only project editors can read these script properties; do not put the password or spreadsheet ID in `Index.html`.
4. Deploy → **New deployment** → **Web app**. Choose **Execute as: Me** so the script can update the selected spreadsheet, and set access to **Anyone** so the static page can reach the login endpoint without a Google sign-in. The endpoint only accepts the one configured admin login and authenticated sessions. The supplied password is short; replace it with a unique strong passphrase in `ADMIN_PASSWORD` before making the endpoint public.
5. Copy the deployed URL ending in `/exec` and paste it into `APPS_SCRIPT_URL` near the top of `index.html`.
6. Publish `index.html` as a static HTTPS page, for example with GitHub Pages. Open that page on the phone, sign in, and allow camera access. The live QR detector uses the browser's built-in `BarcodeDetector` API; browsers without it can use the manual Membership ID field.

The Apps Script project needs permission to access the spreadsheet as the deploying account. The account must have edit access to the chosen spreadsheet. When changing the Apps Script code, deploy a new version for the live web app.

## Apps Script API

`login(userId, password)` checks the one account stored in Script Properties and returns a six-hour server-side session token. `recordScan(token, scannedText)` verifies that token, finds the exact member row, updates `Status` to numeric `1`, and returns the member's name and join date. `logout(token)` removes the session. Login failures are throttled after eight attempts for five minutes.

`Done` only closes the member card and resumes scanning. The attendance write already happened before that card appeared.
