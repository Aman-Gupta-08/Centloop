const { google } = require('googleapis');

const SHEETS_SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];

let cachedClient = null;
let cachedCredentialsRaw = null;

/**
 * Extract the spreadsheetId from any standard Google Sheets URL.
 * Also accepts a raw spreadsheet ID as a fallback.
 */
function extractSpreadsheetId(sheetUrl) {
  if (!sheetUrl || typeof sheetUrl !== 'string') {
    throw new Error('Google Sheet URL is required.');
  }

  const trimmed = sheetUrl.trim();
  if (!trimmed) {
    throw new Error('Google Sheet URL is required.');
  }

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }

  // Allow direct spreadsheet IDs (typical Google IDs are 25+ chars)
  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) {
    return trimmed;
  }

  throw new Error(
    'Invalid Google Sheet URL. Paste a URL like https://docs.google.com/spreadsheets/d/...'
  );
}

/**
 * Parse service account credentials from GOOGLE_CREDENTIALS_JSON.
 */
function parseCredentials(raw) {
  if (!raw || !raw.trim()) {
    throw new Error(
      'Missing GOOGLE_CREDENTIALS_JSON environment variable on the backend.'
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'GOOGLE_CREDENTIALS_JSON is not valid JSON. Paste the full service account key JSON string.'
    );
  }

  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(
      'GOOGLE_CREDENTIALS_JSON must include client_email and private_key fields.'
    );
  }

  // Handle escaped newlines commonly introduced in hosting env dashboards
  parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  return parsed;
}

/**
 * Build or reuse an authenticated Google Sheets API v4 client.
 */
function getSheetsClient() {
  const raw = process.env.GOOGLE_CREDENTIALS_JSON || '';
  if (cachedClient && cachedCredentialsRaw === raw) {
    return cachedClient;
  }

  const credentials = parseCredentials(raw);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: SHEETS_SCOPES,
  });

  cachedClient = google.sheets({ version: 'v4', auth });
  cachedCredentialsRaw = raw;
  return cachedClient;
}

/**
 * Convert a 0-based column index into an A1 notation column letter (e.g. 0 -> A, 26 -> AA).
 */
function columnIndexToLetter(index) {
  let num = index + 1;
  let letter = '';
  while (num > 0) {
    const remainder = (num - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    num = Math.floor((num - 1) / 26);
  }
  return letter;
}

/**
 * Quote a worksheet title safely for A1 range references.
 */
function escapeSheetTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

/**
 * Find the best matching column index using exact aliases first, then substring aliases.
 */
function findColumnIndex(normalizedHeaders, exactAliases, partialAliases = []) {
  for (const alias of exactAliases) {
    const idx = normalizedHeaders.findIndex((h) => h === alias);
    if (idx !== -1) return idx;
  }
  for (const alias of partialAliases) {
    const idx = normalizedHeaders.findIndex((h) => h.includes(alias));
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * Auto-detect key columns case-insensitively from header row.
 */
function detectColumns(headers) {
  const normalized = headers.map((h) => String(h || '').trim().toLowerCase());

  const name = findColumnIndex(
    normalized,
    ['name', 'full name', 'customer name', 'first name', 'contact name'],
    ['name']
  );
  const phone = findColumnIndex(
    normalized,
    ['whatsapp', 'phone', 'phone number', 'whatsapp number', 'mobile', 'mobile number'],
    ['whatsapp', 'phone', 'mobile', 'contact number']
  );
  const email = findColumnIndex(
    normalized,
    ['email', 'e-mail', 'email address', 'mail'],
    ['email', 'e-mail']
  );
  const status = findColumnIndex(
    normalized,
    ['status', 'delivery status', 'campaign status', 'sent status'],
    ['status']
  );

  return { name, phone, email, status };
}

/**
 * Fetch metadata title for the first worksheet in the spreadsheet.
 */
async function getFirstSheetTitle(sheets, spreadsheetId) {
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets(properties(title,index))',
  });

  const sheetList = meta.data.sheets || [];
  if (sheetList.length === 0) {
    throw new Error('This Google Sheet has no worksheets.');
  }

  return sheetList[0].properties.title;
}

/**
 * Load and parse contacts from the first worksheet of a Google Sheet.
 */
async function loadContacts(sheetUrl) {
  const spreadsheetId = extractSpreadsheetId(sheetUrl);
  const sheets = getSheetsClient();
  const sheetTitle = await getFirstSheetTitle(sheets, spreadsheetId);

  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${escapeSheetTitle(sheetTitle)}!A:ZZ`,
  });

  const rows = response.data.values || [];
  if (rows.length === 0) {
    return {
      spreadsheetId,
      sheetTitle,
      headers: [],
      columns: { name: -1, phone: -1, email: -1, status: -1 },
      statusColIndex: 0,
      statusHeaderMissing: true,
      contacts: [],
      count: 0,
      sampleRows: [],
    };
  }

  const headers = rows[0].map((cell) => String(cell || '').trim());
  const columns = detectColumns(headers);
  const statusHeaderMissing = columns.status === -1;
  const statusColIndex = statusHeaderMissing ? headers.length : columns.status;

  const contacts = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const getValue = (colIdx) =>
      colIdx >= 0 && colIdx < row.length ? String(row[colIdx] ?? '').trim() : '';

    const name = getValue(columns.name);
    const phone = getValue(columns.phone);
    const email = getValue(columns.email);
    const status = getValue(columns.status);

    // Skip rows that are completely blank across key fields and raw cells
    const hasAnyValue = row.some((cell) => String(cell ?? '').trim() !== '');
    if (!hasAnyValue || (!name && !phone && !email)) {
      continue;
    }

    contacts.push({
      rowIndex: i + 1, // 1-based sheet row number (row 1 is header)
      name,
      phone,
      email,
      status,
    });
  }

  const detectedHeaders = statusHeaderMissing ? [...headers, 'status'] : headers;

  return {
    spreadsheetId,
    sheetTitle,
    headers: detectedHeaders,
    columns: {
      ...columns,
      status: statusColIndex,
    },
    statusColIndex,
    statusHeaderMissing,
    contacts,
    count: contacts.length,
    sampleRows: contacts.slice(0, 5),
  };
}

/**
 * Write a delivery status string back into a specific contact row cell in the Google Sheet.
 */
async function updateRowStatus(
  sheetUrl,
  rowIndex,
  statusColIndex,
  statusText,
  options = {}
) {
  const spreadsheetId = extractSpreadsheetId(sheetUrl);
  const sheets = getSheetsClient();
  const sheetTitle = options.sheetTitle || (await getFirstSheetTitle(sheets, spreadsheetId));
  const colLetter = columnIndexToLetter(statusColIndex);
  const escapedTitle = escapeSheetTitle(sheetTitle);

  if (options.ensureHeader) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${escapedTitle}!${colLetter}1`,
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [['status']],
      },
    });
  }

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${escapedTitle}!${colLetter}${rowIndex}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: {
      values: [[statusText]],
    },
  });
}

module.exports = {
  extractSpreadsheetId,
  loadContacts,
  updateRowStatus,
  detectColumns,
  columnIndexToLetter,
};
