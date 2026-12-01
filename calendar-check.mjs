import { listEvents } from "./calendar.mjs";

const now = new Date();
const inAWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // +7 days in ms

const events = await listEvents(now.toISOString(), inAWeek.toISOString());
console.log(`Connected! ${events.length} event(s) in the next 7 days:`);
for (const e of events) {
  console.log("-", e.summary, "|", e.start.dateTime ?? e.start.date);
}