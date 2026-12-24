export const BACKEND_URL = (
  process.env.NEXT_PUBLIC_BACKEND_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:4000"
).replace(/\/+$/, "");

export type WhatsAppState = "disconnected" | "initializing" | "qr" | "connected";

export interface WhatsAppStatusResponse {
  status: WhatsAppState;
  qrCodeDataUrl: string | null;
  error?: string;
}

export interface WhatsAppInitResponse {
  status: WhatsAppState;
  message: string;
  qrCodeDataUrl?: string | null;
}

export interface ContactRow {
  rowIndex: number;
  name: string;
  phone: string;
  email: string;
  status: string;
}

export interface SheetLoadResponse {
  count: number;
  headers: string[];
  sampleRows: ContactRow[];
  columns?: {
    name: number;
    phone: number;
    email: number;
    status: number;
  };
}

export interface CampaignLogEntry {
  id: string;
  timestamp: string;
  rowIndex: number;
  name: string;
  phone?: string;
  email?: string;
  status: "sent" | "failed";
  detail: string;
}

export interface CampaignStatusResponse {
  running: boolean;
  total: number;
  processed: number;
  sent: number;
  failed: number;
  logs: CampaignLogEntry[];
}

export interface CampaignSendPayload {
  sheetUrl: string;
  channels: Array<"whatsapp" | "email">;
  subject: string;
  message: string;
}

export interface CampaignSendResponse {
  started: boolean;
  total: number;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const message =
      typeof data?.error === "string"
        ? data.error
        : typeof data?.message === "string"
          ? data.message
          : `Request failed (${res.status})`;
    throw new Error(message);
  }

  return data as T;
}

export function fetchWhatsAppStatus() {
  return request<WhatsAppStatusResponse>("/api/whatsapp/status");
}

export function initWhatsApp() {
  return request<WhatsAppInitResponse>("/api/whatsapp/init", {
    method: "POST",
  });
}

export function loadSheet(sheetUrl: string) {
  return request<SheetLoadResponse>("/api/sheets/load", {
    method: "POST",
    body: JSON.stringify({ sheetUrl }),
  });
}

export function sendCampaign(payload: CampaignSendPayload) {
  return request<CampaignSendResponse>("/api/campaign/send", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchCampaignStatus() {
  return request<CampaignStatusResponse>("/api/campaign/status");
}
