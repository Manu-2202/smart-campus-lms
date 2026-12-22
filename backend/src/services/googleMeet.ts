import { env } from "../env.js";
import { ApiError } from "../lib/http.js";
import { IntegrationConfig } from "../models.js";

const GOOGLE_OAUTH_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const MEET_URL_RE = /^https:\/\/meet\.google\.com\/[a-z0-9-]+$/i;

const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/userinfo.email",
].join(" ");

let cachedToken: { token: string; expiresAtMs: number; refreshKey: string } | null = null;

function resolveRedirectUri() {
  if (env.GOOGLE_REDIRECT_URI?.trim()) return env.GOOGLE_REDIRECT_URI.trim();
  const base = env.RENDER_EXTERNAL_URL?.trim() || `http://localhost:${env.PORT}`;
  return `${base.replace(/\/+$/, "")}/api/interviews/google/callback`;
}

async function resolveRefreshToken() {
  if (env.GOOGLE_REFRESH_TOKEN?.trim()) {
    return { refreshToken: env.GOOGLE_REFRESH_TOKEN.trim(), accountEmail: undefined as string | undefined };
  }
  const stored = await IntegrationConfig.findOne({ key: "google_calendar" }).lean();
  return {
    refreshToken: stored?.refreshToken?.trim() || "",
    accountEmail: stored?.accountEmail || undefined,
  };
}

export async function getGoogleMeetConfigStatus() {
  const hasClientCreds = !!(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
  const { refreshToken, accountEmail } = await resolveRefreshToken();
  const hasRefreshToken = !!refreshToken;
  return {
    configured: hasClientCreds && hasRefreshToken,
    hasClientCreds,
    hasRefreshToken,
    calendarId: env.GOOGLE_CALENDAR_ID || "primary",
    redirectUri: resolveRedirectUri(),
    accountEmail,
  };
}

export function buildGoogleOAuthUrl(state: string) {
  if (!env.GOOGLE_CLIENT_ID?.trim() || !env.GOOGLE_CLIENT_SECRET?.trim()) {
    throw new ApiError(
      503,
      "GOOGLE_NOT_CONFIGURED",
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in backend environment variables before connecting Google Calendar."
    );
  }
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID.trim(),
    redirect_uri: resolveRedirectUri(),
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

export async function exchangeGoogleOAuthCode(code: string, userId: string) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new ApiError(503, "GOOGLE_NOT_CONFIGURED", "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required.");
  }

  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: resolveRedirectUri(),
    grant_type: "authorization_code",
  });

  const tokRes = await fetch(GOOGLE_OAUTH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const tokJson: any = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok || !tokJson.access_token) {
    throw new ApiError(502, "GOOGLE_OAUTH_FAILED", tokJson.error_description || tokJson.error || "Google OAuth token exchange failed");
  }

  let accountEmail: string | undefined;
  try {
    const uRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokJson.access_token}` },
    });
    const uJson: any = await uRes.json().catch(() => ({}));
    if (uRes.ok && uJson.email) accountEmail = uJson.email;
  } catch {}

  const existing = await IntegrationConfig.findOne({ key: "google_calendar" });
  const refreshToken = tokJson.refresh_token || existing?.refreshToken;
  if (!refreshToken) {
    throw new ApiError(400, "GOOGLE_NO_REFRESH_TOKEN", "Google did not return a refresh token. Revoke app access or re-approve consent with offline access.");
  }

  await IntegrationConfig.findOneAndUpdate(
    { key: "google_calendar" },
    { key: "google_calendar", refreshToken, ...(accountEmail ? { accountEmail } : {}), updatedBy: userId },
    { upsert: true, new: true }
  );

  cachedToken = {
    token: tokJson.access_token,
    expiresAtMs: Date.now() + Math.max(60, Number(tokJson.expires_in || 3600) - 60) * 1000,
    refreshKey: refreshToken,
  };
  return { accountEmail };
}

async function getAccessToken(): Promise<string> {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const { refreshToken } = await resolveRefreshToken();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new ApiError(
      503,
      "GOOGLE_NOT_CONFIGURED",
      "Google Calendar / Meet API is not configured. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN to backend environment variables (or authorize Google Calendar in setup)."
    );
  }

  if (cachedToken && cachedToken.refreshKey === refreshToken && Date.now() < cachedToken.expiresAtMs) {
    return cachedToken.token;
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const res = await fetch(GOOGLE_OAUTH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    cachedToken = null;
    const msg = data.error_description || data.error || "Failed to refresh Google OAuth access token";
    throw new ApiError(502, "GOOGLE_AUTH_FAILED", `Google authentication failed: ${msg}`);
  }

  cachedToken = {
    token: data.access_token,
    expiresAtMs: Date.now() + Math.max(60, Number(data.expires_in || 3600) - 60) * 1000,
    refreshKey: refreshToken,
  };
  return data.access_token;
}

function extractMeetUrl(eventJson: any): string {
  const videoEntry = Array.isArray(eventJson?.conferenceData?.entryPoints)
    ? eventJson.conferenceData.entryPoints.find((e: any) => e?.entryPointType === "video" && typeof e?.uri === "string")
    : null;
  const candidate = String(videoEntry?.uri || eventJson?.hangoutLink || "").trim();
  return MEET_URL_RE.test(candidate) ? candidate : "";
}

export interface MeetAttendee {
  email: string;
  displayName?: string;
}

export async function createGoogleMeetEvent(input: {
  title: string;
  description?: string;
  candidateName?: string;
  candidateEmail?: string;
  attendees?: MeetAttendee[];
  startTime: Date;
  endTime: Date;
  requestId: string;
}): Promise<{ googleEventId: string; googleMeetUrl: string }> {
  const accessToken = await getAccessToken();
  const calendarId = encodeURIComponent(env.GOOGLE_CALENDAR_ID || "primary");

  const attendeeList = input.attendees?.length
    ? input.attendees.filter(a => a.email?.trim()).map(a => ({ email: a.email.trim(), ...(a.displayName ? { displayName: a.displayName } : {}) }))
    : input.candidateEmail
      ? [{ email: input.candidateEmail.trim(), ...(input.candidateName ? { displayName: input.candidateName } : {}) }]
      : [];

  const descParts = [
    input.candidateName && input.candidateEmail ? `Candidate: ${input.candidateName} (${input.candidateEmail})` : "",
    input.description ? input.description : "",
  ].filter(Boolean);

  const payload = {
    summary: input.title,
    ...(descParts.length ? { description: descParts.join("\n\n") } : {}),
    start: { dateTime: input.startTime.toISOString(), timeZone: "UTC" },
    end: { dateTime: input.endTime.toISOString(), timeZone: "UTC" },
    ...(attendeeList.length ? { attendees: attendeeList } : {}),
    conferenceData: {
      createRequest: {
        requestId: input.requestId,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    },
  };

  // sendUpdates=none prevents Google Calendar from emailing calendar management URLs;
  // our backend handles candidate email invitations with ONLY the Google Meet link.
  const createRes = await fetch(
    `${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events?conferenceDataVersion=1&sendUpdates=none`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }
  );
  let eventJson: any = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    const errMsg = eventJson?.error?.message || `Google Calendar API HTTP ${createRes.status}`;
    throw new ApiError(502, "GOOGLE_CALENDAR_ERROR", `Failed to create Google Meet event: ${errMsg}`);
  }

  const googleEventId = String(eventJson?.id || "").trim();
  if (!googleEventId) {
    throw new ApiError(502, "GOOGLE_EVENT_MISSING", "Google Calendar did not return a valid event ID.");
  }

  let googleMeetUrl = extractMeetUrl(eventJson);
  for (let attempt = 0; !googleMeetUrl && attempt < 3; attempt++) {
    await new Promise(r => setTimeout(r, 500));
    const pollRes = await fetch(`${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events/${encodeURIComponent(googleEventId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (pollRes.ok) {
      eventJson = await pollRes.json().catch(() => ({}));
      googleMeetUrl = extractMeetUrl(eventJson);
    }
  }

  if (!googleMeetUrl) {
    // Clean up orphaned event that failed to produce a genuine Google Meet link
    await fetch(`${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events/${encodeURIComponent(googleEventId)}?sendUpdates=none`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => {});
    throw new ApiError(
      502,
      "GOOGLE_MEET_MISSING",
      "Google Calendar created an event without a Meet conference URL. Ensure Google Meet is enabled on the connected Google account/Workspace."
    );
  }

  return { googleEventId, googleMeetUrl };
}

export async function updateGoogleMeetEvent(
  googleEventId: string,
  input: {
    title?: string;
    description?: string;
    startTime?: Date;
    endTime?: Date;
    attendees?: MeetAttendee[];
  }
): Promise<{ googleEventId: string; googleMeetUrl: string }> {
  const accessToken = await getAccessToken();
  const calendarId = encodeURIComponent(env.GOOGLE_CALENDAR_ID || "primary");

  const patch: Record<string, any> = {};
  if (input.title !== undefined) patch.summary = input.title;
  if (input.description !== undefined) patch.description = input.description;
  if (input.startTime) patch.start = { dateTime: input.startTime.toISOString(), timeZone: "UTC" };
  if (input.endTime) patch.end = { dateTime: input.endTime.toISOString(), timeZone: "UTC" };
  if (input.attendees) {
    patch.attendees = input.attendees
      .filter(a => a.email?.trim())
      .map(a => ({ email: a.email.trim(), ...(a.displayName ? { displayName: a.displayName } : {}) }));
  }

  const res = await fetch(
    `${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events/${encodeURIComponent(googleEventId)}?conferenceDataVersion=1&sendUpdates=none`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(patch),
    }
  );
  const eventJson: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = eventJson?.error?.message || `Google Calendar API HTTP ${res.status}`;
    throw new ApiError(502, "GOOGLE_CALENDAR_ERROR", `Failed to update Google Meet event: ${errMsg}`);
  }
  return {
    googleEventId: String(eventJson.id || googleEventId),
    googleMeetUrl: extractMeetUrl(eventJson),
  };
}

export async function getGoogleMeetEventDetails(googleEventId: string): Promise<{
  status: string;
  googleMeetUrl: string;
  startTime?: string;
  endTime?: string;
}> {
  const accessToken = await getAccessToken();
  const calendarId = encodeURIComponent(env.GOOGLE_CALENDAR_ID || "primary");
  const res = await fetch(`${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events/${encodeURIComponent(googleEventId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const eventJson: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = eventJson?.error?.message || `Google Calendar API HTTP ${res.status}`;
    throw new ApiError(502, "GOOGLE_CALENDAR_ERROR", `Failed to retrieve Google Meet details: ${errMsg}`);
  }
  return {
    status: String(eventJson.status || "confirmed"),
    googleMeetUrl: extractMeetUrl(eventJson),
    startTime: eventJson.start?.dateTime,
    endTime: eventJson.end?.dateTime,
  };
}

export async function cancelGoogleCalendarEvent(googleEventId?: string | null) {
  if (!googleEventId) return;
  try {
    const status = await getGoogleMeetConfigStatus();
    if (!status.configured) return;
    const accessToken = await getAccessToken();
    const calendarId = encodeURIComponent(env.GOOGLE_CALENDAR_ID || "primary");
    await fetch(`${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events/${encodeURIComponent(googleEventId)}?sendUpdates=none`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    // Graceful cleanup: cancellation in LMS must succeed even if external calendar event was already removed
  }
}
