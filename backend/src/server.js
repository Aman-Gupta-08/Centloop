require('dotenv').config();

const express = require('express');
const cors = require('cors');

const { loadContacts, updateRowStatus } = require('./services/sheets');
const { sendEmail } = require('./services/email');
const {
  initWhatsApp,
  getWhatsAppStatus,
  sendWhatsAppMessage,
  destroyClient,
} = require('./services/whatsapp');

const app = express();
const PORT = Number(process.env.PORT) || 4000;
const MAX_LOGS = 500;

// Allow FRONTEND_URL (supports comma-separated origins and strips trailing slashes)
const normalizeOrigin = (url) => String(url || '').trim().replace(/\/+$/, '');
const configuredOrigins = (process.env.FRONTEND_URL || 'http://localhost:3000')
  .split(',')
  .map(normalizeOrigin)
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      // Allow server-to-server requests (curl, cron-job.org, health checks)
      if (!origin) return callback(null, true);
      const cleanOrigin = normalizeOrigin(origin);
      if (configuredOrigins.includes('*') || configuredOrigins.includes(cleanOrigin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
  })
);

app.use(express.json({ limit: '2mb' }));

// In-memory campaign state (v1.0 personal use — no database)
let campaignState = {
  running: false,
  total: 0,
  processed: 0,
  sent: 0,
  failed: 0,
  logs: [],
};

function appendLog(entry) {
  campaignState.logs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (campaignState.logs.length > MAX_LOGS) {
    campaignState.logs.length = MAX_LOGS;
  }
}

function personalizeMessage(template, name) {
  const safeName = String(name || '').trim();
  return String(template || '').replace(/\{\{\s*name\s*\}\}/gi, safeName);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelayMs(minMs = 3000, maxMs = 6000) {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

function normalizeChannels(channels) {
  const set = new Set();
  if (Array.isArray(channels)) {
    for (const ch of channels) {
      const value = String(ch || '').trim().toLowerCase();
      if (value === 'whatsapp' || value === 'wa') set.add('whatsapp');
      if (value === 'email' || value === 'mail') set.add('email');
    }
  } else if (channels && typeof channels === 'object') {
    if (channels.whatsapp) set.add('whatsapp');
    if (channels.email) set.add('email');
  }
  return Array.from(set);
}

async function runCampaignInBackground({
  sheetUrl,
  sheetTitle,
  statusColIndex,
  statusHeaderMissing,
  contacts,
  channels,
  subject,
  message,
}) {
  const useWhatsApp = channels.includes('whatsapp');
  const useEmail = channels.includes('email');
  let headerEnsured = !statusHeaderMissing;

  try {
    for (let i = 0; i < contacts.length; i++) {
      const contact = contacts[i];
      const displayName = contact.name || `Row ${contact.rowIndex}`;
      const personalizedText = personalizeMessage(message, contact.name);

      const sentChannels = [];
      const errors = [];

      if (useWhatsApp) {
        try {
          if (!contact.phone) {
            throw new Error('Missing phone');
          }
          await sendWhatsAppMessage(contact.phone, personalizedText);
          sentChannels.push('WA');
        } catch (err) {
          errors.push(`WA: ${err.message || 'Send failed'}`);
        }
      }

      if (useEmail) {
        try {
          if (!contact.email) {
            throw new Error('Missing email');
          }
          await sendEmail({
            to: contact.email,
            subject,
            text: personalizedText,
          });
          sentChannels.push('Email');
        } catch (err) {
          errors.push(`Email: ${err.message || 'Send failed'}`);
        }
      }

      const isSuccess = errors.length === 0 && sentChannels.length > 0;
      const isPartial = errors.length > 0 && sentChannels.length > 0;

      let sheetStatusText;
      if (isSuccess) {
        sheetStatusText = `SENT (${sentChannels.join('/')})`;
        campaignState.sent += 1;
      } else if (isPartial) {
        sheetStatusText = `SENT (${sentChannels.join('/')}) | FAILED: ${errors.join('; ')}`;
        campaignState.failed += 1;
      } else {
        sheetStatusText = `FAILED: ${errors.join('; ') || 'No channel succeeded'}`;
        campaignState.failed += 1;
      }

      campaignState.processed += 1;

      let sheetSyncWarning = null;
      try {
        await updateRowStatus(sheetUrl, contact.rowIndex, statusColIndex, sheetStatusText, {
          sheetTitle,
          ensureHeader: !headerEnsured,
        });
        headerEnsured = true;
      } catch (err) {
        sheetSyncWarning = `Sheet update failed: ${err.message}`;
      }

      appendLog({
        rowIndex: contact.rowIndex,
        name: displayName,
        phone: contact.phone,
        email: contact.email,
        status: isSuccess ? 'sent' : 'failed',
        detail: sheetSyncWarning
          ? `${sheetStatusText} (${sheetSyncWarning})`
          : sheetStatusText,
      });

      // Randomized 3–6 second delay between contacts (skip after the final contact)
      if (i < contacts.length - 1) {
        await sleep(randomDelayMs(3000, 6000));
      }
    }
  } catch (err) {
    appendLog({
      rowIndex: 0,
      name: 'System',
      status: 'failed',
      detail: `Campaign aborted: ${err.message || 'Unexpected error'}`,
    });
  } finally {
    campaignState.running = false;
  }
}

// Health check for cron-job.org keep-alive (every 10–12 minutes)
app.get('/health', (_req, res) => {
  res.status(200).send('OK');
});

app.get('/api/whatsapp/status', (_req, res) => {
  res.json(getWhatsAppStatus());
});

app.post('/api/whatsapp/init', async (_req, res) => {
  try {
    const state = await initWhatsApp();
    let message = 'Initializing WhatsApp Web client...';
    if (state.status === 'connected') {
      message = 'WhatsApp is already connected.';
    } else if (state.status === 'qr') {
      message = 'Scan the QR code in WhatsApp → Linked Devices.';
    }
    res.json({
      status: state.status,
      message,
      ...(state.qrCodeDataUrl ? { qrCodeDataUrl: state.qrCodeDataUrl } : {}),
    });
  } catch (err) {
    res.status(500).json({
      status: 'disconnected',
      message: err.message || 'Failed to initialize WhatsApp client.',
    });
  }
});

app.post('/api/sheets/load', async (req, res) => {
  try {
    const { sheetUrl } = req.body || {};
    const result = await loadContacts(sheetUrl);

    res.json({
      count: result.count,
      headers: result.headers,
      sampleRows: result.sampleRows,
      columns: result.columns,
    });
  } catch (err) {
    const isClientError =
      /required|invalid google sheet url|no worksheets/i.test(err.message || '');
    res.status(isClientError ? 400 : 500).json({
      error: err.message || 'Failed to load Google Sheet.',
    });
  }
});

app.post('/api/campaign/send', async (req, res) => {
  if (campaignState.running) {
    return res.status(409).json({
      error: 'A campaign is already running. Wait for it to finish before starting another.',
    });
  }

  const { sheetUrl, channels: rawChannels, subject, message } = req.body || {};
  const channels = normalizeChannels(rawChannels);

  if (!sheetUrl || !String(sheetUrl).trim()) {
    return res.status(400).json({ error: 'Google Sheet URL is required.' });
  }

  if (channels.length === 0) {
    return res.status(400).json({
      error: 'Select at least one channel (WhatsApp or Email).',
    });
  }

  if (!message || !String(message).trim()) {
    return res.status(400).json({ error: 'Campaign message cannot be empty.' });
  }

  if (channels.includes('email') && (!subject || !String(subject).trim())) {
    return res.status(400).json({
      error: 'Email subject is required when Email channel is selected.',
    });
  }

  if (channels.includes('whatsapp') && getWhatsAppStatus().status !== 'connected') {
    return res.status(400).json({
      error: 'WhatsApp is not connected. Click Connect WhatsApp and scan the QR code first.',
    });
  }

  let sheetData;
  try {
    sheetData = await loadContacts(sheetUrl);
  } catch (err) {
    return res.status(400).json({
      error: err.message || 'Failed to load contacts from Google Sheet.',
    });
  }

  if (sheetData.count === 0) {
    return res.status(400).json({
      error: 'No valid contact rows found in this Google Sheet.',
    });
  }

  campaignState = {
    running: true,
    total: sheetData.count,
    processed: 0,
    sent: 0,
    failed: 0,
    logs: [],
  };

  // Start background send loop without blocking HTTP response
  setImmediate(() => {
    runCampaignInBackground({
      sheetUrl,
      sheetTitle: sheetData.sheetTitle,
      statusColIndex: sheetData.statusColIndex,
      statusHeaderMissing: sheetData.statusHeaderMissing,
      contacts: sheetData.contacts,
      channels,
      subject: String(subject || '').trim(),
      message: String(message),
    });
  });

  return res.json({
    started: true,
    total: sheetData.count,
  });
});

app.get('/api/campaign/status', (_req, res) => {
  res.json(campaignState);
});

// Centralized error handler (including CORS rejections)
app.use((err, _req, res, _next) => {
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

const server = app.listen(PORT, () => {
  console.log(`Centloop backend listening on port ${PORT}`);
});

async function shutdown() {
  await destroyClient();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
