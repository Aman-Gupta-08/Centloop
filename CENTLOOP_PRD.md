# Product Requirements Document (PRD): Centloop

**Project Name:** Centloop  
**Version:** 1.0 (Personal-Use MVP)  
**Future Version:** 2.0 (Public Multi-User SaaS)  
**Status:** Ready for Development  
**Separation Rule:** Completely standalone project — zero database, code, or hosting coupling with Sewcreative.

---

## 1. Product Overview

**Centloop** is a lightweight bulk-messaging web application that lets the user paste a Google Sheet link containing customer contacts (`name`, `phone`, `email`), select messaging channels (**WhatsApp**, **Email**, or both), write a personalized message using `{{name}}`, and send the campaign in one click with safe paced delays.

For **Version 1.0**, Centloop is built strictly for **personal use**—opening the URL goes straight to the sender workspace with no landing page, no login screen, and no database. The codebase is kept modular so it can smoothly expand into a public multi-user SaaS (with landing page, auth, and Neon PostgreSQL) in **Version 2.0**.

---

## 2. Goals & Non-Goals

### Goals (v1.0 MVP)
* **One-URL simplicity:** Opening the frontend immediately shows the campaign tool.
* **Zero per-message cost:** Uses `whatsapp-web.js` for WhatsApp and **Nodemailer + Gmail SMTP (App Password)** for Email.
* **Google Sheet as the single source of truth:** Reads customer rows directly from a pasted Google Sheet URL and writes delivery status (`SENT` / `FAILED`) back into the sheet.
* **Paced, safe sending:** Runs sends in the background with randomized delays (3–6 seconds per contact) to reduce spam/ban risk.
* **Always-awake free backend:** Exposes a `/health` endpoint for external keep-alive pings (every 10–12 minutes via `cron-job.org`) so Render's free tier stays responsive.

### Non-Goals (Deferred to v2.0)
* Public marketing landing page
* User registration, login, or multi-tenant sessions
* Neon PostgreSQL database
* SMS channel / Android SMS gateway / paid DLT APIs

---

## 3. Target User & Core Workflow

**Primary User (v1.0):** Project owner (personal bulk campaigns to customers exported from Sewcreative into a Google Sheet).

### End-to-End User Flow
1. Open the deployed Vercel URL (`https://centloop.vercel.app` or local `http://localhost:3000`).
2. Check the **WhatsApp Status** panel; if disconnected, click **Connect WhatsApp** and scan the QR code from **WhatsApp → Linked Devices**.
3. Paste a **Google Sheet URL** and click **Load Sheet**.
4. Verify the preview count (e.g., `42 contacts loaded`) and detected columns (`name`, `phone`, `email`, `status`).
5. Check **WhatsApp**, **Email**, or **both**.
6. Enter an **Email Subject** (if Email is checked) and write the campaign message in the description box (supports `{{name}}` placeholder).
7. Click **Send Campaign**.
8. Monitor the live progress bar (`Processed / Total`, `Sent`, `Failed`) and real-time log as the backend processes contacts in the background and updates the Google Sheet.

---

## 4. Tech Stack & Deployment Architecture

| Layer | Technology | Hosting | Purpose |
| :--- | :--- | :--- | :--- |
| **Frontend UI** | Next.js (App Router) + Tailwind CSS | **Vercel** (Free) | Single-page workspace: WhatsApp QR card, Sheet URL loader, channel selector, message composer, live progress log |
| **Backend API** | Node.js + Express | **Render** (Free, Docker) | Background send queue, WhatsApp Web client, Gmail SMTP mailer, Google Sheets sync, `/health` endpoint |
| **WhatsApp Engine** | `whatsapp-web.js` + `qrcode` | Inside Render container | Headless Chromium QR pairing & paced message delivery |
| **Email Engine** | `nodemailer` (Gmail SMTP) | Inside Render container | Direct sending via Gmail address + 16-char App Password |
| **Data Source** | Google Sheets API v4 (`googleapis`) | Google Cloud (Free) | Reads contact rows and writes `SENT` / `FAILED` status back |
| **Keep-Alive** | `cron-job.org` (Free) | External | Pings `GET /health` every 10–12 minutes to prevent Render 15-min idle sleep |

---

## 5. Functional Requirements

### 5.1 WhatsApp Connection (`whatsapp-web.js`)
* Must run with `LocalAuth` and low-memory Chromium flags (`--no-sandbox`, `--disable-setuid-sandbox`, `--disable-dev-shm-usage`, `--disable-gpu`, `--single-process`, `--no-zygote`) for Render's 512 MB free tier.
* Exposes connection states: `disconnected`, `qr`, `connected`.
* Auto-formats 10-digit Indian phone numbers by prefixing `91` and appending `@c.us` when no country code is present.
* Handles graceful QR re-pairing if Render restarts/redeploys and clears ephemeral session storage.

### 5.2 Google Sheets Integration
* Extracts `spreadsheetId` from any standard Google Sheets URL.
* Reads the first worksheet and auto-detects header columns (case-insensitive): `name`, `phone` / `whatsapp`, `email`, `status`.
* Skips blank rows and trims whitespace from phone numbers and emails.
* Creates/updates a `status` cell for each processed row (`SENT (WA/Email)`, `FAILED: <reason>`).

### 5.3 Email Sender (Nodemailer + Gmail SMTP)
* Authenticates using `GMAIL_USER` and `GMAIL_APP_PASSWORD` environment variables.
* Supports plain-text personalized emails using `{{name}}` substitution.
* Includes paced delays to stay within Gmail's rolling 24-hour cap (up to 500 recipients/day on free `@gmail.com`).

### 5.4 Campaign Execution & Live Status
* `POST /api/campaign/send` responds immediately after starting the background loop to avoid HTTP timeouts.
* `GET /api/campaign/status` returns `{ running, total, processed, sent, failed, logs }`, polled by the frontend every 2–3 seconds while a campaign is running.
* Randomized **3–6 second delay** between each contact.

---

## 6. Backend API Contract

| Method & Endpoint | Request Body | Response |
| :--- | :--- | :--- |
| `GET /health` | — | `200 OK` (`"OK"`) |
| `GET /api/whatsapp/status` | — | `{ status, qrCodeDataUrl }` |
| `POST /api/whatsapp/init` | — | `{ status, message }` |
| `POST /api/sheets/load` | `{ sheetUrl }` | `{ count, headers, sampleRows }` |
| `POST /api/campaign/send` | `{ sheetUrl, channels, subject, message }` | `{ started: true, total }` |
| `GET /api/campaign/status` | — | `{ running, total, processed, sent, failed, logs }` |

---

## 7. Environment Variables

### Backend (Render)
* `PORT` — Server port (default `4000`, provided automatically by Render)
* `FRONTEND_URL` — Allowed CORS origin (e.g., `https://centloop.vercel.app`)
* `GMAIL_USER` — Dedicated sender Gmail address
* `GMAIL_APP_PASSWORD` — 16-character Google App Password (no spaces)
* `GOOGLE_CREDENTIALS_JSON` — Full JSON string of the Google Cloud Service Account key

### Frontend (Vercel)
* `NEXT_PUBLIC_API_URL` — Base URL of the deployed Render backend (e.g., `https://centloop-backend.onrender.com`)

---

## 8. Version 2.0 Roadmap (Future Public SaaS)
When transitioning Centloop from personal use to a public product:
1. Add a clean, human-crafted **Light + Dark Mode landing page** (`/`) inspired by Linear/Stripe.
2. Add **Neon PostgreSQL** + Authentication (`/login`) with encrypted per-user Gmail App Passwords.
3. Support isolated multi-user `whatsapp-web.js` sessions (`clientId: user.id`) on an upgraded persistent server (Railway Hobby or DigitalOcean Droplet).
4. Add campaign history logs and per-user rate limits.