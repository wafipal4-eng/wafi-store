import { NextResponse } from "next/server";
import twilio from "twilio";
import { whatsappTwilio } from "@/app/lib/constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const sender = process.env.TWILIO_PHONE_NUMBER;
const contentSid = process.env.TWILIO_CONTENT_SID;
// Recipient is decided on the server ONLY. Never trust the browser for this.
const ownerNumber = process.env.WHATSAPP_OWNER_NUMBER || whatsappTwilio;
const notificationsEnabled =
  process.env.WHATSAPP_NOTIFICATIONS_ENABLED !== "false";

// Best-effort per-IP rate limit (in-memory; per serverless instance).
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 5;
const hits = new Map<string, number[]>();
const rateLimited = (ip: string) => {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > MAX_PER_WINDOW;
};

const clean = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, max);

const asWhatsAppAddress = (phone: string) => {
  const trimmed = phone.trim();
  if (trimmed.startsWith("whatsapp:")) return trimmed;
  const normalized = trimmed.replace(/[^\d+]/g, "");
  return `whatsapp:${normalized.startsWith("+") ? normalized : `+${normalized}`}`;
};

export async function POST(req: Request) {
  try {
    if (!notificationsEnabled) {
      return NextResponse.json({ error: "Notifications disabled." }, { status: 503 });
    }
    if (!accountSid || !authToken || !sender || !contentSid || !ownerNumber) {
      return NextResponse.json({ error: "Notifications are not configured." }, { status: 500 });
    }

    // Same-origin only
    const origin = req.headers.get("origin");
    const host = req.headers.get("host");
    if (origin && host && new URL(origin).host !== host) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    if (rateLimited(ip)) {
      return NextResponse.json({ error: "Too many requests." }, { status: 429 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      variables?: Record<string, unknown>;
    };
    const v = body.variables || {};
    const variables = {
      "1": clean(v["1"], 30),
      "2": clean(v["2"], 60),
      "3": clean(v["3"], 600),
    };
    if (!variables["1"] || !variables["2"] || !variables["3"]) {
      return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
    }

    const client = twilio(accountSid, authToken);
    const message = await client.messages.create({
      from: asWhatsAppAddress(sender),
      to: asWhatsAppAddress(ownerNumber),
      contentSid,
      contentVariables: JSON.stringify(variables),
    });

    return NextResponse.json({ success: true, sid: message.sid });
  } catch (error) {
    console.error("send-whatsapp error:", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Failed to send notification." }, { status: 502 });
  }
}
