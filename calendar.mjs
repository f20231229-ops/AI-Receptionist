
import { JWT } from "google-auth-library";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Load .env (safe to call again even if agent.mjs already did)
process.loadEnvFile(fileURLToPath(new URL(".env", import.meta.url)));

// Read the robot's key file
const keyPath = fileURLToPath(new URL("google-key.json", import.meta.url));
const key = JSON.parse(readFileSync(keyPath, "utf8"));

// The robot: its email + private key + what it's allowed to do (scope)
const robot = new JWT({
  email: key.client_email,
  key: key.private_key,
  scopes: ["https://www.googleapis.com/auth/calendar.events"], // events only
});
const CALENDAR = encodeURIComponent(process.env.GOOGLE_CALENDAR_ID);
const EVENTS_URL = `https://www.googleapis.com/calendar/v3/calendars/${CALENDAR}/events`;

// One helper for every Google call: get a fresh token, call, check errors
async function callGoogle(url, options = {}) {
  const { token } = await robot.getAccessToken(); // reuses the token until it expires
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`Google ${response.status}: ${data.error?.message}`);
  return data;
}
 // Read events between two times (ISO format, e.g. "2026-12-01T09:30:00+05:30")
 export async function listEvents(fromISO, toISO, employeeId) {
  const params = new URLSearchParams({
    timeMin: fromISO,
    timeMax: toISO,
    singleEvents: "true",
    orderBy: "startTime",
    timeZone: "Asia/Kolkata",
  });
  // Only events with the hidden label employeeId=e1 (for example)
  if (employeeId) params.append("privateExtendedProperty", `employeeId=${employeeId}`);
  const data = await callGoogle(`${EVENTS_URL}?${params}`);
  return data.items ?? [];
}

// Create a meeting for one employee. start/end are JavaScript Date objects.
export async function createEvent({ employeeId, summary, description, start, end }) {
  return callGoogle(EVENTS_URL, {
    method: "POST",
    body: JSON.stringify({
      summary,
      description,
      start: { dateTime: start.toISOString(), timeZone: "Asia/Kolkata" },
      end: { dateTime: end.toISOString(), timeZone: "Asia/Kolkata" },
      extendedProperties: { private: { employeeId } }, // the hidden label
    }),
  });
}

 
