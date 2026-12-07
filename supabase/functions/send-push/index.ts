// Family Budget Tracker — send-push Edge Function (Supabase / Deno)
//
// Sends Web Push notifications to family members' installed PWAs.
// Called by the browser app after money is added, Mom replies, or new
// spending is posted. The caller's session token is validated against the
// existing RPCs before anything is sent.
//
// Required secrets (supabase secrets set ...):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
// Provided automatically by Supabase:
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
//
// Never log keys or subscription secrets.

import webpush from "npm:web-push@3.6.7";

const KNOWN_PROFILES = ["mom", "dad", "mau", "maku", "james"];
const ALLOWED_ORIGINS = [
  "https://lukatdamoves.github.io",
  "http://localhost:8000",
  "http://127.0.0.1:8000",
];

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  const allowOrigin = ALLOWED_ORIGINS.includes(origin)
    ? origin
    : "https://lukatdamoves.github.io";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

interface PushSubRow {
  profile_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== "POST") {
    return json(req, { error: "method not allowed" }, 405);
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY") || "";
  const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY") || "";
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") ||
    "https://lukatdamoves.github.io/family-budget-tracker/";

  if (!supabaseUrl || !anonKey || !serviceKey) {
    return json(req, { error: "server not configured" }, 500);
  }
  if (!vapidPublic || !vapidPrivate) {
    return json(req, { error: "push not configured" }, 500);
  }

  let payload: {
    token?: string;
    recipients?: string[];
    title?: string;
    body?: string;
    url?: string;
  };
  try {
    payload = await req.json();
  } catch {
    return json(req, { error: "invalid json" }, 400);
  }

  const token = String(payload.token || "");
  const title = String(payload.title || "Family Budget Tracker").slice(0, 120);
  const body = String(payload.body || "").slice(0, 300);
  const url = String(payload.url || "./").slice(0, 500);
  let recipients = Array.isArray(payload.recipients)
    ? payload.recipients.filter((id) =>
      typeof id === "string" && KNOWN_PROFILES.includes(id)
    )
    : [];
  recipients = [...new Set(recipients)];

  if (!token || recipients.length === 0) {
    return json(req, { error: "token and recipients are required" }, 400);
  }

  // Validate the caller's session. fbt_require_session is intentionally not
  // granted to anon, so validate through fbt_get_state (anon-granted) and
  // read the caller's profile id from the response.
  let callerId = "";
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/fbt_get_state`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_token: token }),
    });
    if (!res.ok) return json(req, { error: "invalid session" }, 401);
    const state = await res.json();
    callerId = String(state?.me?.id || "");
    if (!callerId) return json(req, { error: "invalid session" }, 401);
  } catch {
    return json(req, { error: "session check failed" }, 502);
  }

  // Never notify the person who triggered the event.
  recipients = recipients.filter((id) => id !== callerId);
  if (recipients.length === 0) {
    return json(req, { sent: 0, failed: 0, pruned: 0 });
  }

  // Fetch subscriptions for the recipients using the service role key.
  let subs: PushSubRow[] = [];
  try {
    const inList = recipients.map((id) => `"${id}"`).join(",");
    const res = await fetch(
      `${supabaseUrl}/rest/v1/fbt_push_subs?select=profile_id,endpoint,p256dh,auth&profile_id=in.(${inList})`,
      {
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
      },
    );
    if (!res.ok) return json(req, { error: "subscription lookup failed" }, 502);
    subs = await res.json();
  } catch {
    return json(req, { error: "subscription lookup failed" }, 502);
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

  const message = JSON.stringify({ title, body, url });
  let sent = 0;
  let failed = 0;
  let pruned = 0;

  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        message,
        { TTL: 86400 },
      );
      sent += 1;
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        // Subscription is gone (app uninstalled / browser rotated it). Prune it.
        try {
          await fetch(
            `${supabaseUrl}/rest/v1/fbt_push_subs?endpoint=eq.${
              encodeURIComponent(sub.endpoint)
            }`,
            {
              method: "DELETE",
              headers: {
                apikey: serviceKey,
                Authorization: `Bearer ${serviceKey}`,
              },
            },
          );
          pruned += 1;
        } catch {
          failed += 1;
        }
      } else {
        failed += 1;
      }
    }
  }

  return json(req, { sent, failed, pruned });
});
