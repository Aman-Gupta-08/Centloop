const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode');

const PUPPETEER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--single-process',
  '--no-zygote',
];

let client = null;
let initializingPromise = null;
let waStatus = 'disconnected'; // 'disconnected' | 'initializing' | 'qr' | 'connected'
let qrCodeDataUrl = null;
let lastError = null;

/**
 * Normalize a phone number into a WhatsApp chat ID (auto-prefix 10-digit Indian numbers with 91).
 */
function formatWhatsAppId(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) {
    throw new Error('Missing phone number');
  }

  let normalized = digits;
  if (digits.length === 10) {
    normalized = `91${digits}`;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    normalized = `91${digits.slice(1)}`;
  }

  if (normalized.length < 11 || normalized.length > 15) {
    throw new Error(`Invalid phone number: ${phone}`);
  }

  return `${normalized}@c.us`;
}

/**
 * Safely destroy an existing WhatsApp Web client instance.
 */
async function destroyClient() {
  if (!client) return;
  const current = client;
  client = null;
  try {
    await current.destroy();
  } catch {
    // Ignore teardown errors when resetting a disconnected client
  }
}

/**
 * Initialize or reconnect the WhatsApp Web client with LocalAuth and low-memory Chromium flags.
 */
async function initWhatsApp() {
  if (waStatus === 'connected' && client) {
    return getWhatsAppStatus();
  }

  if (initializingPromise) {
    return getWhatsAppStatus();
  }

  await destroyClient();

  waStatus = 'initializing';
  qrCodeDataUrl = null;
  lastError = null;

  const puppeteerConfig = {
    headless: true,
    args: PUPPETEER_ARGS,
  };

  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    puppeteerConfig.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  const instance = new Client({
    authStrategy: new LocalAuth({
      clientId: 'centloop-personal',
    }),
    puppeteer: puppeteerConfig,
  });

  client = instance;

  instance.on('qr', async (qr) => {
    try {
      qrCodeDataUrl = await qrcode.toDataURL(qr, {
        width: 280,
        margin: 2,
      });
      waStatus = 'qr';
      lastError = null;
    } catch (err) {
      lastError = `Failed to render QR code: ${err.message}`;
    }
  });

  instance.on('authenticated', () => {
    lastError = null;
  });

  instance.on('ready', () => {
    waStatus = 'connected';
    qrCodeDataUrl = null;
    lastError = null;
  });

  instance.on('auth_failure', (msg) => {
    waStatus = 'disconnected';
    qrCodeDataUrl = null;
    lastError = `Authentication failed: ${msg || 'Unknown error'}`;
  });

  instance.on('disconnected', (reason) => {
    waStatus = 'disconnected';
    qrCodeDataUrl = null;
    lastError = reason ? `Disconnected: ${reason}` : 'Disconnected';
    if (client === instance) {
      client = null;
    }
  });

  initializingPromise = instance
    .initialize()
    .catch(async (err) => {
      waStatus = 'disconnected';
      qrCodeDataUrl = null;
      lastError = err.message || 'Failed to initialize WhatsApp client';
      if (client === instance) {
        await destroyClient();
      }
    })
    .finally(() => {
      initializingPromise = null;
    });

  return getWhatsAppStatus();
}

/**
 * Get the current WhatsApp connection status and QR code data URL (when waiting for scan).
 */
function getWhatsAppStatus() {
  return {
    status: waStatus,
    qrCodeDataUrl,
    ...(lastError ? { error: lastError } : {}),
  };
}

/**
 * Send a plain-text WhatsApp message to the given phone number.
 */
async function sendWhatsAppMessage(phone, message) {
  if (waStatus !== 'connected' || !client) {
    throw new Error('WhatsApp is not connected. Scan the QR code first.');
  }

  const chatId = formatWhatsAppId(phone);
  await client.sendMessage(chatId, String(message || ''));
  return { chatId };
}

module.exports = {
  initWhatsApp,
  getWhatsAppStatus,
  sendWhatsAppMessage,
  formatWhatsAppId,
  destroyClient,
};
