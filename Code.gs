const APP_TITLE = 'AATCC AUST Student Chapter';
const SESSION_TTL_SECONDS = 21600;
const LOGIN_FAILURE_LIMIT = 8;
const LOGIN_LOCK_SECONDS = 300;

/** API health page. The camera interface is hosted separately from HTMLService. */
function doGet() {
  return HtmlService.createHtmlOutput(APP_TITLE + ' ID Card Scanner API is ready.');
}

/**
 * Handles same-origin-free form posts from the static scanner page. The reply
 * posts back to the top-level page; the client accepts it only with its random
 * one-use nonce. No browser CORS access to spreadsheet data is needed.
 */
function doPost(event) {
  let nonce = '';
  let parentOrigin = '';
  try {
    const request = JSON.parse((event && event.parameter && event.parameter.payload) || '{}');
    nonce = String(request.nonce || '');
    const suppliedOrigin = String(request.parentOrigin || '');
    if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(suppliedOrigin) || /^http:\/\/localhost(?::\d+)?$/i.test(suppliedOrigin)) {
      parentOrigin = suppliedOrigin;
    } else {
      throw new Error('Scanner page origin is not valid.');
    }
    let result;
    if (request.action === 'login') {
      result = login(request.userId, request.password);
    } else if (request.action === 'recordScan') {
      result = recordScan(request.token, request.membershipId);
    } else if (request.action === 'logout') {
      result = logout(request.token);
    } else {
      throw new Error('Unsupported request.');
    }
    return postMessageResponse_(nonce, { result: result }, parentOrigin);
  } catch (error) {
    return postMessageResponse_(nonce, { error: error && error.message ? error.message : 'Request failed.' }, parentOrigin);
  }
}

function postMessageResponse_(nonce, response, parentOrigin) {
  if (!parentOrigin) parentOrigin = 'https://invalid.local';
  const message = JSON.stringify(Object.assign({ nonce: nonce }, response))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
    '<script>window.top.postMessage(' + message + ', ' + JSON.stringify(parentOrigin) + ');</script></body></html>';
  return HtmlService.createHtmlOutput(html)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Checks the one configured admin account and returns a short-lived session token. */
function login(userId, password) {
  const cache = CacheService.getScriptCache();
  if (cache.get('login_locked') === '1') {
    throw new Error('Too many attempts. Try again in a few minutes.');
  }

  const props = PropertiesService.getScriptProperties();
  const expectedUserId = props.getProperty('ADMIN_USER_ID');
  const expectedPassword = props.getProperty('ADMIN_PASSWORD');
  if (!expectedUserId || !expectedPassword) {
    throw new Error('Admin login is not configured. Add ADMIN_USER_ID and ADMIN_PASSWORD in Apps Script settings.');
  }

  const userMatches = constantTimeEqual(String(userId || ''), expectedUserId);
  const passwordMatches = constantTimeEqual(String(password || ''), expectedPassword);
  if (!userMatches || !passwordMatches) {
    const lock = LockService.getScriptLock();
    lock.waitLock(5000);
    try {
      const failures = Number(cache.get('login_failures') || 0) + 1;
      if (failures >= LOGIN_FAILURE_LIMIT) {
        cache.put('login_locked', '1', LOGIN_LOCK_SECONDS);
        cache.remove('login_failures');
      } else {
        cache.put('login_failures', String(failures), LOGIN_LOCK_SECONDS);
      }
    } finally {
      lock.releaseLock();
    }
    throw new Error('User ID or password is incorrect.');
  }

  cache.remove('login_failures');
  const token = Utilities.getUuid();
  cache.put('session:' + token, 'admin', SESSION_TTL_SECONDS);
  return { token: token, expiresIn: SESSION_TTL_SECONDS };
}

/** Used to reject expired or invalid sessions before enabling the camera. */
function verifySession(token) {
  return isAuthenticated_(token);
}

/** Finds a member by the exact displayed Membership ID and writes numeric 1 to Status. */
function recordScan(token, scannedText) {
  requireSession_(token);
  const membershipId = String(scannedText || '').trim();
  if (!membershipId || membershipId.length > 128 || /[\u0000-\u001f\u007f]/.test(membershipId)) {
    throw new Error('This QR code does not contain a valid Membership ID.');
  }

  const props = PropertiesService.getScriptProperties();
  const spreadsheetId = props.getProperty('SPREADSHEET_ID');
  if (!spreadsheetId) {
    throw new Error('Spreadsheet is not connected yet. Add SPREADSHEET_ID in Apps Script settings.');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    const sheetName = props.getProperty('SHEET_NAME');
    const sheet = sheetName ? spreadsheet.getSheetByName(sheetName) : spreadsheet.getSheets()[0];
    if (!sheet) throw new Error('The configured sheet tab could not be found.');

    const lastColumn = sheet.getLastColumn();
    const lastRow = sheet.getLastRow();
    if (lastRow < 2 || lastColumn < 1) throw new Error('The sheet needs a header row and at least one member.');

    const headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0]
      .map(function (value) { return String(value).trim().toLowerCase(); });
    const idColumn = headers.indexOf('membership id') + 1;
    const nameColumn = headers.indexOf('name') + 1;
    const joinedColumn = headers.indexOf('joined on') + 1;
    const statusColumn = headers.indexOf('status') + 1;
    if (!idColumn || !nameColumn || !joinedColumn || !statusColumn) {
      throw new Error('Required headers are Membership ID, Name, Joined on, and Status.');
    }

    const rows = sheet.getRange(2, 1, lastRow - 1, lastColumn).getDisplayValues();
    const matches = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (String(rows[i][idColumn - 1]).trim() === membershipId) matches.push(i);
    }
    if (matches.length === 0) throw new Error('No member was found for this Membership ID.');
    if (matches.length > 1) throw new Error('This Membership ID appears more than once. Ask the sheet owner to resolve the duplicate.');

    const rowIndex = matches[0] + 2;
    sheet.getRange(rowIndex, statusColumn).setValue(1);
    return {
      membershipId: String(rows[matches[0]][idColumn - 1]).trim(),
      name: String(rows[matches[0]][nameColumn - 1]).trim() || 'Member',
      joinedOn: String(rows[matches[0]][joinedColumn - 1]).trim() || '—',
      status: 'Present'
    };
  } finally {
    lock.releaseLock();
  }
}

/** Clear a user's server-side session token on logout. */
function logout(token) {
  if (token) CacheService.getScriptCache().remove('session:' + String(token));
  return true;
}

function requireSession_(token) {
  if (!isAuthenticated_(token)) throw new Error('Your session expired. Log in again to continue.');
}

function isAuthenticated_(token) {
  if (typeof token !== 'string' || !/^[0-9a-f-]{36}$/i.test(token)) return false;
  return CacheService.getScriptCache().get('session:' + token) === 'admin';
}

function constantTimeEqual(left, right) {
  let difference = left.length ^ right.length;
  const maxLength = Math.max(left.length, right.length);
  for (let i = 0; i < maxLength; i += 1) {
    difference |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return difference === 0;
}
