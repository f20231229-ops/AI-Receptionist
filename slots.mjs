 // slots.mjs
  // Works out WHEN an employee is free on a given day.
  // It reads their meetings (via calendar.mjs) and does the time maths.

  import { listEvents } from "./calendar.mjs";

  // Office rules. Change these and the whole slot finder follows.
  const OPEN = "09:30";  // office opens
  const CLOSE = "18:30"; // office closes (meetings must END by this time)
  const STEP = 30;       // offer a possible start time every 30 minutes

  /**
   * toDate: turn a date + clock time into an exact moment in India time.
   *
   * Input:  date - "2026-12-02"
   *         hhmm - "09:30"
   * Output: a JavaScript Date for 2 Dec 2026, 09:30 India time
   *
   * The "+05:30" is what makes it India time, not UTC.
   */
  export const toDate = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:30`);

  /**
   * toHHMM: the reverse of toDate - turn a moment into "09:30".
   *
   * Input:  d - a JavaScript Date
   * Output: a string like "09:30" or "14:00" (India time, 24-hour clock)
   *
   * Used so Maya can say the time out loud.
   */
  export const toHHMM = (d) =>
    d.toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false,
    });

  /**
   * findFreeSlots: list the start times when an employee is free.
   *
   * Input:  employeeId  - e.g. "e1" (Priya)
   *         date        - "2026-12-02"
   *         durationMin - how long the meeting is, e.g. 30 or 60
   * Output: an array of start times, e.g. ["09:30", "10:00", "14:30"]
   *         (empty array on weekends or if the day is full)
   *
   * How it works:
   *   1. Weekend?  -> closed, return []
   *   2. Read this employee's meetings for that day
   *   3. Walk through the day every 30 min; keep a start time only if the
   *      whole meeting fits before closing, is in the future, and doesn't
   *      overlap any busy meeting
   */
  export async function findFreeSlots(employeeId, date, durationMin) {
    // --- 1. Weekend check (0 = Sunday, 6 = Saturday) ---
    // Use 12:00 noon so the day can't shift because of time zones
    const weekday = toDate(date, "12:00").getUTCDay();
    if (weekday === 0 || weekday === 6) return [];

    const dayStart = toDate(date, OPEN);
    const dayEnd = toDate(date, CLOSE);

    // --- 2. Busy times: this employee's meetings as [start, end] pairs ---
    const events = await listEvents(dayStart.toISOString(), dayEnd.toISOString(), employeeId);
    const busy = events.map((e) =>
      e.start.dateTime
        ? [new Date(e.start.dateTime), new Date(e.end.dateTime)] // normal timed meeting
        : [dayStart, dayEnd]                                     // all-day event blocks the whole day
    );

    // --- 3. Try every possible start time ---
    const free = [];
    const now = new Date();
    const lengthMs = durationMin * 60 * 1000; // minutes -> milliseconds

    // Loop condition: the meeting must END by closing time
    for (let t = dayStart.getTime(); t + lengthMs <= dayEnd.getTime(); t += STEP * 60 * 1000) {
      const start = new Date(t);
      const end = new Date(t + lengthMs);

      // Skip times that have already passed (e.g. 10:00 when it's now 14:00)
      if (start <= now) continue;

      // Overlap test: clashes if new meeting starts before a busy one ends
      // AND ends after that busy one starts. Touching edges (12:00/12:00) is OK.
      const clashes = busy.some(([bs, be]) => start < be && end > bs);

      if (!clashes) free.push(toHHMM(start));
    }

    return free;
  }