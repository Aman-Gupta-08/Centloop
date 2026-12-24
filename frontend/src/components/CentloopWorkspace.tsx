"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CampaignStatusResponse,
  SheetLoadResponse,
  WhatsAppState,
  fetchCampaignStatus,
  fetchWhatsAppStatus,
  initWhatsApp,
  loadSheet,
  sendCampaign,
} from "@/lib/api";

const INITIAL_CAMPAIGN: CampaignStatusResponse = {
  running: false,
  total: 0,
  processed: 0,
  sent: 0,
  failed: 0,
  logs: [],
};

function formatTime(iso: string) {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function CentloopWorkspace() {
  // WhatsApp connection state
  const [waStatus, setWaStatus] = useState<WhatsAppState>("disconnected");
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string | null>(null);
  const [waError, setWaError] = useState<string | null>(null);
  const [waConnecting, setWaConnecting] = useState(false);

  // Google Sheet state
  const [sheetUrl, setSheetUrl] = useState("");
  const [sheetLoading, setSheetLoading] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [sheetData, setSheetData] = useState<SheetLoadResponse | null>(null);

  // Campaign composer state
  const [useWhatsApp, setUseWhatsApp] = useState(true);
  const [useEmail, setUseEmail] = useState(false);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Live campaign progress state
  const [campaign, setCampaign] =
    useState<CampaignStatusResponse>(INITIAL_CAMPAIGN);
  const [backendReachable, setBackendReachable] = useState<boolean | null>(
    null
  );

  const pollWhatsApp = useCallback(async () => {
    try {
      const data = await fetchWhatsAppStatus();
      setWaStatus(data.status);
      setQrCodeDataUrl(data.qrCodeDataUrl);
      setWaError(data.error || null);
      setBackendReachable(true);
      if (data.status === "connected" || data.status === "disconnected") {
        setWaConnecting(false);
      }
    } catch {
      setBackendReachable(false);
    }
  }, []);

  const pollCampaign = useCallback(async () => {
    try {
      const data = await fetchCampaignStatus();
      setCampaign(data);
      setBackendReachable(true);
    } catch {
      setBackendReachable(false);
    }
  }, []);

  // Initial sync on mount
  useEffect(() => {
    pollWhatsApp();
    pollCampaign();
  }, [pollWhatsApp, pollCampaign]);

  // Poll WhatsApp status every 3s while connecting or waiting for QR
  const shouldPollWhatsApp =
    waConnecting || waStatus === "initializing" || waStatus === "qr";

  useEffect(() => {
    if (!shouldPollWhatsApp) return;
    const id = setInterval(pollWhatsApp, 3000);
    return () => clearInterval(id);
  }, [shouldPollWhatsApp, pollWhatsApp]);

  // Poll campaign progress every 2s while running
  useEffect(() => {
    if (!campaign.running) return;
    const id = setInterval(pollCampaign, 2000);
    return () => clearInterval(id);
  }, [campaign.running, pollCampaign]);

  async function handleConnectWhatsApp() {
    setWaError(null);
    setWaConnecting(true);
    try {
      const res = await initWhatsApp();
      setWaStatus(res.status);
      if (res.qrCodeDataUrl) {
        setQrCodeDataUrl(res.qrCodeDataUrl);
      }
      setBackendReachable(true);
      await pollWhatsApp();
    } catch (err) {
      setWaConnecting(false);
      setWaError(
        err instanceof Error ? err.message : "Could not connect to backend."
      );
    }
  }

  async function handleLoadSheet(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = sheetUrl.trim();
    if (!trimmed) {
      setSheetError("Paste a Google Sheet URL to load contacts.");
      return;
    }
    setSheetLoading(true);
    setSheetError(null);
    try {
      const data = await loadSheet(trimmed);
      setSheetData(data);
      setSendError(null);
      setBackendReachable(true);
    } catch (err) {
      setSheetData(null);
      setSheetError(
        err instanceof Error ? err.message : "Failed to load Google Sheet."
      );
    } finally {
      setSheetLoading(false);
    }
  }

  function handleInsertNameToken() {
    const token = "{{name}}";
    const el = textareaRef.current;
    if (!el) {
      setMessage((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? message.length;
    const end = el.selectionEnd ?? message.length;
    const next = message.slice(0, start) + token + message.slice(end);
    setMessage(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  }

  async function handleSendCampaign(e: React.FormEvent) {
    e.preventDefault();
    setSendError(null);

    const channels: Array<"whatsapp" | "email"> = [];
    if (useWhatsApp) channels.push("whatsapp");
    if (useEmail) channels.push("email");

    if (!sheetUrl.trim()) {
      setSendError("Paste and load a Google Sheet URL first.");
      return;
    }
    if (channels.length === 0) {
      setSendError("Select at least one channel (WhatsApp or Email).");
      return;
    }
    if (useWhatsApp && waStatus !== "connected") {
      setSendError(
        "WhatsApp is not connected. Click Connect WhatsApp and scan the QR code first."
      );
      return;
    }
    if (useEmail && !subject.trim()) {
      setSendError("Enter an email subject line before sending.");
      return;
    }
    if (!message.trim()) {
      setSendError("Write a campaign message before sending.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await sendCampaign({
        sheetUrl: sheetUrl.trim(),
        channels,
        subject: subject.trim(),
        message,
      });
      setCampaign({
        running: true,
        total: res.total,
        processed: 0,
        sent: 0,
        failed: 0,
        logs: [],
      });
      setBackendReachable(true);
      await pollCampaign();
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "Failed to start campaign."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const progressPct =
    campaign.total > 0
      ? Math.min(100, Math.round((campaign.processed / campaign.total) * 100))
      : 0;

  const firstSampleName =
    sheetData?.sampleRows.find((r) => r.name)?.name || "Aarav";
  const previewText = message.trim()
    ? message.replace(/\{\{\s*name\s*\}\}/gi, firstSampleName)
    : "";

  const waBadge = (() => {
    if (waStatus === "connected") {
      return {
        label: "Connected",
        dot: "bg-[#16A34A]",
        pill: "border-[#16A34A]/25 bg-[#16A34A]/10 text-[#15803D]",
      };
    }
    if (waStatus === "qr" || waStatus === "initializing" || waConnecting) {
      return {
        label: "Waiting for QR",
        dot: "bg-amber-500 animate-pulse",
        pill: "border-amber-200 bg-amber-50 text-amber-800",
      };
    }
    return {
      label: "Disconnected",
      dot: "bg-neutral-400",
      pill: "border-[#E5E7EB] bg-[#F7F7F8] text-neutral-600",
    };
  })();

  return (
    <div className="min-h-screen bg-workspace text-ink">
      {/* Top Charcoal Header */}
      <header className="sticky top-0 z-10 border-b border-white/10 bg-[#0F1115] text-white">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-white text-[#0F1115]">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M22 2 11 13" />
                <path d="M22 2 15 22l-4-9-9-4Z" />
              </svg>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-[15px] font-semibold tracking-tight">
                Centloop
              </span>
              <span className="font-mono text-[11px] text-neutral-400">
                v1.0
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-neutral-300">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                backendReachable === true
                  ? "bg-[#16A34A]"
                  : backendReachable === false
                    ? "bg-red-400"
                    : "bg-neutral-500"
              }`}
            />
            <span className="hidden sm:inline">
              {backendReachable === true
                ? "API Ready"
                : backendReachable === false
                  ? "API Offline"
                  : "Checking API"}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-5 py-7 sm:px-6">
        {/* Top Two-Column Row: WhatsApp Connection + Google Sheet Input */}
        <div className="grid gap-5 lg:grid-cols-12">
          {/* 1. WhatsApp Connection Card */}
          <section className="flex flex-col rounded-xl border border-[#E5E7EB] bg-white p-5 lg:col-span-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold tracking-tight text-[#0F1115]">
                  WhatsApp Connection
                </h2>
                <p className="mt-1 text-xs text-neutral-500">
                  Link your device via WhatsApp Web QR pairing.
                </p>
              </div>
              <span
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${waBadge.pill}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${waBadge.dot}`} />
                {waBadge.label}
              </span>
            </div>

            <div className="mt-4 flex flex-1 flex-col justify-between gap-4">
              {waStatus === "qr" && qrCodeDataUrl ? (
                <div className="flex flex-col items-center rounded-lg border border-[#E5E7EB] bg-[#F7F7F8] p-4">
                  <div className="rounded-lg border border-[#E5E7EB] bg-white p-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrCodeDataUrl}
                      alt="WhatsApp Web QR code"
                      className="h-48 w-48"
                    />
                  </div>
                  <p className="mt-3 text-center text-xs text-neutral-600">
                    Open <span className="font-medium text-[#0F1115]">WhatsApp</span>{" "}
                    &rarr; <span className="font-medium text-[#0F1115]">Linked Devices</span>{" "}
                    &rarr; scan this QR code.
                  </p>
                </div>
              ) : waStatus === "initializing" || waConnecting ? (
                <div className="flex items-center justify-center gap-2.5 rounded-lg border border-dashed border-[#E5E7EB] bg-[#F7F7F8] px-4 py-8 text-xs text-neutral-600">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-300 border-t-[#0F1115]" />
                  <span>Starting headless WhatsApp client&hellip;</span>
                </div>
              ) : waStatus === "connected" ? (
                <div className="rounded-lg border border-[#16A34A]/20 bg-[#16A34A]/5 px-4 py-3.5 text-xs text-[#15803D]">
                  WhatsApp session is active and ready to send paced campaign
                  messages.
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-[#E5E7EB] bg-[#F7F7F8] px-4 py-3.5 text-xs text-neutral-500">
                  Not linked yet. Click Connect WhatsApp to generate a live QR
                  code.
                </div>
              )}

              {waError ? (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {waError}
                </p>
              ) : null}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleConnectWhatsApp}
                  disabled={waConnecting || waStatus === "initializing"}
                  className="inline-flex h-9 items-center justify-center rounded-lg bg-[#0F1115] px-4 text-xs font-medium text-white transition-colors hover:bg-[#1f242d] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {waStatus === "connected"
                    ? "Reconnect WhatsApp"
                    : waStatus === "qr"
                      ? "Refresh QR Code"
                      : "Connect WhatsApp"}
                </button>
                <button
                  type="button"
                  onClick={pollWhatsApp}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-3 text-xs font-medium text-neutral-700 transition-colors hover:bg-[#F7F7F8]"
                >
                  Check Status
                </button>
              </div>
            </div>
          </section>

          {/* 2. Google Sheet Input Card */}
          <section className="flex flex-col rounded-xl border border-[#E5E7EB] bg-white p-5 lg:col-span-7">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#0F1115]">
                Google Sheet Source
              </h2>
              <p className="mt-1 text-xs text-neutral-500">
                Paste a Google Sheet shared with your service account. Auto-detects{" "}
                <span className="font-mono text-[11px] text-neutral-700">name</span>,{" "}
                <span className="font-mono text-[11px] text-neutral-700">phone</span>,{" "}
                <span className="font-mono text-[11px] text-neutral-700">email</span>, and{" "}
                <span className="font-mono text-[11px] text-neutral-700">status</span>.
              </p>
            </div>

            <form
              onSubmit={handleLoadSheet}
              className="mt-4 flex flex-col gap-2.5 sm:flex-row"
            >
              <input
                type="url"
                value={sheetUrl}
                onChange={(e) => setSheetUrl(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/..."
                aria-label="Google Sheet URL"
                className="h-9 flex-1 rounded-lg border border-[#E5E7EB] bg-white px-3 text-xs text-[#0F1115] placeholder:text-neutral-400 focus:border-[#0F1115] focus:outline-none focus:ring-1 focus:ring-[#0F1115]"
              />
              <button
                type="submit"
                disabled={sheetLoading}
                className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg bg-[#0F1115] px-4 text-xs font-medium text-white transition-colors hover:bg-[#1f242d] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {sheetLoading ? "Loading…" : "Load Sheet"}
              </button>
            </form>

            {sheetError ? (
              <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {sheetError}
              </p>
            ) : null}

            {sheetData ? (
              <div className="mt-4 flex-1 space-y-3">
                {/* Inline Preview Pill */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E7EB] bg-[#F7F7F8] px-3 py-1 text-xs font-medium text-[#0F1115]">
                    <span className="font-mono">{sheetData.count}</span>
                    {sheetData.count === 1 ? "contact loaded" : "contacts loaded"}
                  </span>
                  {sheetData.headers.map((header) => (
                    <span
                      key={header}
                      className="rounded-md border border-[#E5E7EB] bg-white px-2 py-0.5 font-mono text-[11px] text-neutral-600"
                    >
                      {header}
                    </span>
                  ))}
                </div>

                {/* Sample Rows Preview */}
                {sheetData.sampleRows.length > 0 ? (
                  <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#E5E7EB] bg-[#F7F7F8] text-[11px] font-medium text-neutral-500">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Name</th>
                          <th className="px-3 py-2">Phone</th>
                          <th className="px-3 py-2">Email</th>
                          <th className="px-3 py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E7EB] bg-white">
                        {sheetData.sampleRows.map((row) => (
                          <tr key={row.rowIndex}>
                            <td className="px-3 py-2 font-mono text-[11px] text-neutral-400">
                              #{row.rowIndex}
                            </td>
                            <td className="px-3 py-2 font-medium text-[#0F1115]">
                              {row.name || "—"}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-neutral-600">
                              {row.phone || "—"}
                            </td>
                            <td className="px-3 py-2 text-neutral-600">
                              {row.email || "—"}
                            </td>
                            <td className="px-3 py-2 text-[11px] text-neutral-500">
                              {row.status || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed border-[#E5E7EB] bg-[#F7F7F8] px-3 py-3 text-xs text-neutral-500">
                    Sheet loaded, but no non-empty contact rows were found.
                  </p>
                )}
              </div>
            ) : (
              <div className="mt-4 flex flex-1 items-center rounded-lg border border-dashed border-[#E5E7EB] bg-[#F7F7F8] px-4 py-6 text-xs text-neutral-500">
                Loaded contact count and sample rows will appear here.
              </div>
            )}
          </section>
        </div>

        {/* 3. Campaign Composer */}
        <section className="rounded-xl border border-[#E5E7EB] bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#0F1115]">
                Campaign Composer
              </h2>
              <p className="mt-1 text-xs text-neutral-500">
                Choose channels and write your message. Sends are paced 3&ndash;6
                seconds apart per contact.
              </p>
            </div>
          </div>

          <form onSubmit={handleSendCampaign} className="mt-5 space-y-4">
            {/* Channel Checkboxes */}
            <div>
              <span className="mb-2 block text-xs font-medium text-neutral-700">
                Channels
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#E5E7EB] bg-white px-3.5 py-2 text-xs font-medium text-[#0F1115] transition-colors hover:bg-[#F7F7F8]">
                  <input
                    type="checkbox"
                    checked={useWhatsApp}
                    onChange={(e) => setUseWhatsApp(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-neutral-300 accent-[#0F1115]"
                  />
                  <span>WhatsApp</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#E5E7EB] bg-white px-3.5 py-2 text-xs font-medium text-[#0F1115] transition-colors hover:bg-[#F7F7F8]">
                  <input
                    type="checkbox"
                    checked={useEmail}
                    onChange={(e) => setUseEmail(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-neutral-300 accent-[#0F1115]"
                  />
                  <span>Email</span>
                </label>
              </div>
            </div>

            {/* Email Subject (Conditional) */}
            {useEmail ? (
              <div>
                <label
                  htmlFor="email-subject"
                  className="mb-1.5 block text-xs font-medium text-neutral-700"
                >
                  Email Subject
                </label>
                <input
                  id="email-subject"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="A quick update from us"
                  className="h-9 w-full rounded-lg border border-[#E5E7EB] bg-white px-3 text-xs text-[#0F1115] placeholder:text-neutral-400 focus:border-[#0F1115] focus:outline-none focus:ring-1 focus:ring-[#0F1115]"
                />
              </div>
            ) : null}

            {/* Message Textarea + Quick {{name}} Insert */}
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label
                  htmlFor="campaign-message"
                  className="text-xs font-medium text-neutral-700"
                >
                  Message
                </label>
                <button
                  type="button"
                  onClick={handleInsertNameToken}
                  className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-[#F7F7F8] px-2 py-1 font-mono text-[11px] font-medium text-[#0F1115] transition-colors hover:bg-neutral-200/70"
                >
                  + {"{{name}}"}
                </button>
              </div>
              <textarea
                id="campaign-message"
                ref={textareaRef}
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Hi {{name}}, wanted to share a quick update with you..."
                className="w-full resize-y rounded-lg border border-[#E5E7EB] bg-white px-3 py-2.5 text-sm leading-relaxed text-[#0F1115] placeholder:text-neutral-400 focus:border-[#0F1115] focus:outline-none focus:ring-1 focus:ring-[#0F1115]"
              />
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
                <span>
                  {previewText ? (
                    <>
                      Preview:{" "}
                      <span className="text-neutral-700">
                        {previewText.slice(0, 90)}
                        {previewText.length > 90 ? "…" : ""}
                      </span>
                    </>
                  ) : (
                    "Supports {{name}} personalization."
                  )}
                </span>
                <span className="font-mono">{message.length} chars</span>
              </div>
            </div>

            {sendError ? (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {sendError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-xs text-neutral-500">
                {sheetData
                  ? `Ready to send to ${sheetData.count} contact${sheetData.count === 1 ? "" : "s"}.`
                  : "Load a Google Sheet above to preview recipients."}
              </p>
              <button
                type="submit"
                disabled={submitting || campaign.running}
                className="inline-flex h-10 items-center justify-center rounded-lg bg-[#0F1115] px-5 text-xs font-medium text-white transition-colors hover:bg-[#1f242d] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {campaign.running
                  ? "Campaign Running…"
                  : submitting
                    ? "Starting…"
                    : "Send Campaign"}
              </button>
            </div>
          </form>
        </section>

        {/* 4. Live Progress & Log */}
        <section className="rounded-xl border border-[#E5E7EB] bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#0F1115]">
                Live Progress &amp; Log
              </h2>
              <p className="mt-1 text-xs text-neutral-500">
                {campaign.running
                  ? "Sending in background — polling every 2 seconds."
                  : campaign.total > 0
                    ? "Most recent campaign run."
                    : "Start a campaign to track live delivery status."}
              </p>
            </div>

            <div className="flex items-center gap-4 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-neutral-500">Sent</span>
                <span className="rounded-md border border-[#E5E7EB] bg-[#F7F7F8] px-2 py-0.5 font-mono font-medium text-[#0F1115]">
                  {campaign.sent}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-neutral-500">Failed</span>
                <span className="rounded-md border border-[#E5E7EB] bg-[#F7F7F8] px-2 py-0.5 font-mono font-medium text-red-700">
                  {campaign.failed}
                </span>
              </div>
            </div>
          </div>

          {/* Animated Progress Bar */}
          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-neutral-700">
                {campaign.processed} / {campaign.total} processed
              </span>
              <span className="font-mono text-neutral-500">{progressPct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#E5E7EB]">
              <div
                className={`h-full rounded-full bg-[#0F1115] transition-all duration-500 ease-out ${
                  campaign.running ? "animate-pulse" : ""
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          {/* Status Log List */}
          <div className="mt-4">
            {campaign.logs.length > 0 ? (
              <ul className="log-scroll max-h-80 divide-y divide-[#E5E7EB] overflow-y-auto rounded-lg border border-[#E5E7EB] bg-white">
                {campaign.logs.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-col gap-1 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide ${
                          entry.status === "sent"
                            ? "border border-[#E5E7EB] bg-[#F7F7F8] text-[#0F1115]"
                            : "border border-red-200 bg-red-50 text-red-700"
                        }`}
                      >
                        {entry.status === "sent" ? "SENT" : "FAILED"}
                      </span>
                      <span className="truncate font-medium text-[#0F1115]">
                        {entry.name}
                      </span>
                      {entry.rowIndex > 0 ? (
                        <span className="shrink-0 font-mono text-[11px] text-neutral-400">
                          Row {entry.rowIndex}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-3 sm:shrink-0">
                      <span className="truncate text-[11px] text-neutral-600">
                        {entry.detail}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-neutral-400">
                        {formatTime(entry.timestamp)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="rounded-lg border border-dashed border-[#E5E7EB] bg-[#F7F7F8] px-4 py-6 text-center text-xs text-neutral-500">
                No delivery logs yet.
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
