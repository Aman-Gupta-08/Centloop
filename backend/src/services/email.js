const nodemailer = require('nodemailer');

let cachedTransporter = null;
let cachedAuthKey = null;

/**
 * Build or reuse the Gmail SMTP Nodemailer transporter.
 */
function getTransporter() {
  const user = (process.env.GMAIL_USER || '').trim();
  const pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');

  if (!user || !pass) {
    throw new Error(
      'Missing GMAIL_USER or GMAIL_APP_PASSWORD environment variables on the backend.'
    );
  }

  const authKey = `${user}:${pass}`;
  if (cachedTransporter && cachedAuthKey === authKey) {
    return { transporter: cachedTransporter, user };
  }

  cachedTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user,
      pass,
    },
  });
  cachedAuthKey = authKey;

  return { transporter: cachedTransporter, user };
}

/**
 * Send a plain-text email through Gmail SMTP.
 */
async function sendEmail({ to, subject, text }) {
  const recipient = String(to || '').trim();
  if (!recipient) {
    throw new Error('Missing email address');
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new Error(`Invalid email address: ${recipient}`);
  }

  const cleanSubject = String(subject || '').trim();
  if (!cleanSubject) {
    throw new Error('Email subject is required');
  }

  const { transporter, user } = getTransporter();

  const info = await transporter.sendMail({
    from: user,
    to: recipient,
    subject: cleanSubject,
    text: String(text || ''),
  });

  return info;
}

module.exports = {
  sendEmail,
};
