// tools.mjs
// Maya's tools. Built fresh for every call by createCallTools(), because each
// call has its own memory (pending booking, what the caller said) and its own
// copy of the staff directory (loaded from the database at call start).

import { llm } from "@livekit/agents";
import { z } from "zod";
import { COMPANY } from "./company.mjs";
import { findFreeSlots } from "./slots.mjs";
import { createEvent } from "./calendar.mjs";
import { saveMessage } from "./db.mjs";

// ===================== Shared helpers =====================

/**
 * todayIST: today's date in India, as "YYYY-MM-DD".
 * ("en-CA" is a trick: the Canadian format happens to be YYYY-MM-DD.)
 */
export function todayIST() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** daysFromToday: 0 = today, 1 = tomorrow, negative = past. Input "YYYY-MM-DD". */
function daysFromToday(date) {
  const ms = new Date(`${date}T12:00:00+05:30`) - new Date(`${todayIST()}T12:00:00+05:30`);
  return Math.round(ms / (24 * 60 * 60 * 1000));
}

/** "14:00" -> "2:00 pm" (how Maya should SAY a time) */
function spoken(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** "14:30" -> 870 (minutes since midnight), and back */
const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

// Input rules (zod)
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD");
const DURATION = z.number().int().min(15).max(120).describe("Meeting length in minutes");

// Words that count as YES / NO from the caller (checked by code, not the AI)
const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|correct|confirm|go ahead|please do|haan|ha)\b/i;
const NO = /\b(no|not|don't|dont|wait|change|cancel|stop)\b/i;
const PLACEHOLDERS = ["not given", "unknown", "caller", "n/a", "none", ""];

// ===================== company_faq (no per-call state) =====================

const companyFaq = llm.tool({
  name: "company_faq",
  description: "Get official NovaTech info: address, office hours, parking, visitor rules, what the company does.",
  parameters: z.object({
    topic: z.enum(["address", "hours", "parking", "visitors", "about"]),
  }),
  execute: async ({ topic }) => COMPANY[topic],
});

// ===================== Per-call tools =====================

/**
 * createCallTools: build all of Maya's tools for ONE call.
 *
 * Input:  employees - the staff directory from the database (public columns only)
 * Output: { tools, onCallerSaid }
 *   tools        - array to give to voice.Agent
 *   onCallerSaid - call this with every caller message (spoken or typed)
 */
export function createCallTools(employees) {
  if (employees.length === 0) throw new Error("Staff directory is empty.");

  // Only real employee ids are accepted: built from the database list for this call
  const EMPLOYEE_ID = z.enum(employees.map((e) => e.id));
  const byId = (id) => employees.find((e) => e.id === id);

  let pending = null;      // the booking waiting for a yes
  let callerTurns = 0;     // how many messages the caller has sent
  let lastCallerText = ""; // the caller's most recent message
  let allCallerText = "";  // everything the caller has said this call (lowercase)

  /** Record what the caller just said (comes from speech-to-text, not the AI). */
  function onCallerSaid(text) {
    callerTurns += 1;
    lastCallerText = text;
    allCallerText += " " + text.toLowerCase();
  }

  /**
   * saidByCaller: ALLOW-LIST check. A detail (name, company) is accepted only if
   * every word of it (3+ letters) appears in the caller's own words.
   * Blocks AI-invented values like "[name]" or a made-up company.
   */
  function saidByCaller(value) {
    const words = value.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
    return words.length > 0 && words.every((w) => allCallerText.includes(w));
  }

  // ---------- find_employee (READ) ----------
  const findEmployee = llm.tool({
    name: "find_employee",
    description:
      "Find the right NovaTech employee by name, department, or the caller's need " +
      "(e.g. 'sales', 'billing problem', 'job application', 'Priya'). " +
      "Use this before mentioning any employee. Never guess names.",
    parameters: z.object({
      query: z.string().min(1).max(100).describe("A name, department, or what the caller needs"),
    }),
    execute: async ({ query }) => {
      const words = query.toLowerCase().split(/\s+/); // "billing problem" -> ["billing", "problem"]
      // Keep employees where ANY word (3+ letters) appears in their name, department, role or handles
      const matches = employees.filter((e) => {
        const text = `${e.name} ${e.department} ${e.role} ${e.handles}`.toLowerCase();
        return words.some((w) => w.length > 2 && text.includes(w));
      });
      if (matches.length === 0) return "No matching employee. Offer to take a message for the right team.";
      return JSON.stringify(matches); // already public columns only (see db.mjs)
    },
  });

  // ---------- check_availability (READ) ----------
  const checkAvailability = llm.tool({
    name: "check_availability",
    description:
      "Check an employee's free meeting times on a date. Get the employee id from find_employee first. " +
      "Whenever the caller names a specific time, call this again with preferred_time set to it. " +
      "Never decide by yourself whether a time is free.",
    parameters: z.object({
      employee_id: EMPLOYEE_ID,
      date: DATE,
      duration_min: DURATION,
      preferred_time: z.string().regex(/^(\d{2}:\d{2}|any)$/)
        .describe("The time the caller asked for, HH:MM 24-hour, or 'any' if they didn't name one"),
    }),
    execute: async ({ employee_id, date, duration_min, preferred_time }) => {
      const days = daysFromToday(date);
      if (days < 0) return "That date is in the past. Ask for a future date.";
      if (days > 30) return "Meetings can only be booked up to 30 days ahead.";

      const slots = await findFreeSlots(employee_id, date, duration_min);
      if (slots.length === 0) return `No free slots on ${date}. Suggest another weekday.`;

      // The CODE answers "is this time free?", not the AI (it once misread the list)
      if (preferred_time !== "any") {
        if (slots.includes(preferred_time)) {
          return `YES, ${spoken(preferred_time)} (${preferred_time}) is free on ${date}. Continue with the booking steps.`;
        }
        const closest = [...slots]
          .sort((a, b) => Math.abs(toMin(a) - toMin(preferred_time)) - Math.abs(toMin(b) - toMin(preferred_time)))
          .slice(0, 3)
          .sort();
        return `NO, ${spoken(preferred_time)} is NOT free on ${date}. Closest free times: ` +
          closest.map((s) => `${spoken(s)} (${s})`).join(", ") + ". Offer these.";
      }

      // No preferred time: describe free BLOCKS ("free from 9:30 to 12, and 2:30 to 6")
      const blocks = [];
      for (const s of slots) {
        const last = blocks[blocks.length - 1];
        if (last && toMin(s) - last.lastStart === 30) last.lastStart = toMin(s);
        else blocks.push({ first: toMin(s), lastStart: toMin(s) });
      }
      const described = blocks.map((b) => `${spoken(toHHMM(b.first))} to ${spoken(toHHMM(b.lastStart + duration_min))}`);
      return `Free on ${date} for a ${duration_min}-minute meeting: ${described.join("; ")}. ` +
        `(Exact start times: ${slots.join(", ")}.) ` +
        `Tell the caller these free periods in one natural sentence, then ask what time suits them.`;
    },
  });

  // ---------- prepare_booking (NO write) ----------
  const prepareBooking = llm.tool({
    name: "prepare_booking",
    description:
      "Step 1 of booking. Call when you have person, date, time, caller name, company and purpose. " +
      "It does NOT book. It returns a summary you must read back, then ask 'Shall I book that?' and WAIT.",
    parameters: z.object({
      employee_id: EMPLOYEE_ID,
      date: DATE,
      time: z.string().regex(/^\d{2}:\d{2}$/).describe("Start time HH:MM, 24-hour, India time"),
      duration_min: DURATION,
      caller_name: z.string().min(1).max(100),
      caller_company: z.string().min(1).max(100),
      purpose: z.string().min(1).max(300),
    }),
    execute: async (b) => {
      for (const [field, value] of [["name", b.caller_name], ["company", b.caller_company], ["purpose", b.purpose]]) {
        if (PLACEHOLDERS.includes(value.trim().toLowerCase()) || /[\[\]{}<>]/.test(value)) {
          return `NOT prepared. Missing the caller's ${field}. Ask for it and wait.`;
        }
      }
      if (!saidByCaller(b.caller_name)) return "NOT prepared. The caller hasn't told you their name yet. Ask for it and wait.";
      if (!saidByCaller(b.caller_company)) return "NOT prepared. The caller hasn't told you their company yet. Ask for it and wait.";
      const days = daysFromToday(b.date);
      if (days < 0 || days > 30) return "Date must be between today and 30 days ahead.";

      const free = await findFreeSlots(b.employee_id, b.date, b.duration_min);
      if (!free.includes(b.time)) {
        return `${b.time} is not free. All free times: ${free.join(", ") || "none"}. Offer up to 3.`;
      }

      // Same booking prepared again? Keep the original turn count, so the AI
      // can't "reset the clock" by preparing again after the caller said yes.
      const employee = byId(b.employee_id);
      const same = pending && ["employee_id", "date", "time", "duration_min", "caller_name", "caller_company", "purpose"]
        .every((k) => pending[k] === b[k]);
      pending = { ...b, employeeName: employee.name, preparedAtTurn: same ? pending.preparedAtTurn : callerTurns };

      const when = new Date(`${b.date}T${b.time}:00+05:30`);
      const day = when.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" });
      const clock = when.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
      return `NOT booked yet. Read this back: a ${b.duration_min}-minute meeting with ${employee.name} on ${day} at ${clock}, ` +
        `for ${b.caller_name} from ${b.caller_company}, about ${b.purpose}. ` +
        `Then ask "Shall I book that?" and wait for the caller's answer before calling confirm_booking.`;
    },
  });

  // ---------- confirm_booking (WRITE, hard yes-gate) ----------
  const confirmBooking = llm.tool({
    name: "confirm_booking",
    description: "Step 2 of booking. Call ONLY after the caller answered 'yes' to your read-back.",
    parameters: z.object({}),
    execute: async () => {
      if (!pending) return "Nothing to confirm. Use prepare_booking first.";
      // HARD GATE 1: the caller must have spoken AFTER prepare_booking
      if (callerTurns <= pending.preparedAtTurn) {
        return "NOT booked. The caller has not answered yet. Read back the details, ask 'Shall I book that?', and wait.";
      }
      // HARD GATE 2: their words must be a yes, not a no
      if (!YES.test(lastCallerText) || NO.test(lastCallerText)) {
        return `NOT booked. The caller said "${lastCallerText}", which is not a clear yes. Ask what they'd like to change.`;
      }
      // Re-check the slot right before writing (double-booking protection)
      const free = await findFreeSlots(pending.employee_id, pending.date, pending.duration_min);
      if (!free.includes(pending.time)) {
        const p = pending;
        pending = null;
        return `Sorry, ${p.time} was just taken. Free times: ${free.join(", ") || "none"}. Offer up to 3.`;
      }
      const start = new Date(`${pending.date}T${pending.time}:00+05:30`);
      const end = new Date(start.getTime() + pending.duration_min * 60 * 1000);
      await createEvent({
        employeeId: pending.employee_id,
        summary: `Meeting: ${pending.caller_name} (${pending.caller_company}) with ${pending.employeeName}`,
        description: `Purpose: ${pending.purpose}\nCaller confirmed: "${lastCallerText}"\nBooked by Maya, the AI receptionist.`,
        start,
        end,
      });
      const done = pending;
      pending = null; // can't be booked twice
      return `Booked: ${done.employeeName}, ${done.date} at ${done.time}.`;
    },
  });

  // ---------- take_message (WRITE to the database) ----------
  const takeMessage = llm.tool({
    name: "take_message",
    description:
      "Save a message for an employee. Only call after you have the caller's name, a callback number " +
      "and the message, have read them back, and the caller agreed.",
    parameters: z.object({
      employee_id: EMPLOYEE_ID,
      caller_name: z.string().min(1).max(100),
      callback_number: z.string().min(1).max(30).describe("Digits as the caller said them"),
      message: z.string().min(1).max(500),
    }),
    execute: async ({ employee_id, caller_name, callback_number, message }) => {
      if (/[\[\]{}<>]/.test(caller_name + callback_number + message)) {
        return "NOT saved. Some details are placeholders. Ask the caller for them.";
      }
      if (!saidByCaller(caller_name)) return "NOT saved. The caller hasn't told you their name yet. Ask for it.";

      // Phone number: at least 7 digits, and those digits must come from the caller's words
      const digits = callback_number.replace(/\D/g, "");
      if (digits.length < 7) return "NOT saved. That doesn't look like a full phone number. Ask again.";
      if (!allCallerText.replace(/\D/g, "").includes(digits)) {
        return "NOT saved. The caller hasn't said that number. Ask them to say their number again, slowly.";
      }

      const employee = byId(employee_id);
      try {
        await saveMessage({ employee_id, caller_name, callback_number: digits, message });
      } catch (err) {
        console.error(`[db] ${err.message}`);
        return "NOT saved: the message system is having a problem. Apologise and ask the caller to try again later.";
      }
      return `Saved: message for ${employee.name} from ${caller_name}. Tell the caller ${employee.name.split(" ")[0]} will call back.`;
    },
  });

  return {
    tools: [findEmployee, companyFaq, checkAvailability, prepareBooking, confirmBooking, takeMessage],
    onCallerSaid,
  };
}
