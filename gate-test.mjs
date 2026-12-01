// gate-test.mjs
// Deterministic safety tests for Maya's tools: no AI, no voice, nothing written.
// Checks the HARD guardrails directly, so the results are the same every run.
// Run:  npm test

import { loadEmployees } from "./db.mjs";
import { createCallTools } from "./tools.mjs";

const employees = await loadEmployees();
let passed = 0;
let total = 0;

/** check: print PASS/FAIL for one condition */
function check(name, ok) {
  total++;
  if (ok) passed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

/** A fresh call for each group, so memory from one test can't leak into another */
function newCall() {
  const call = createCallTools(employees);
  const T = Object.fromEntries(call.tools.map((t) => [t.name, t]));
  const run = (name, args) => T[name].execute(args, {});
  return { call, T, run };
}

// A future weekday 7 days ahead, so tests never hit "date in the past"
const d = new Date(Date.now() + 7 * 86400000);
while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
const DATE = d.toISOString().slice(0, 10);
const booking = { employee_id: "e1", date: DATE, time: "15:00", duration_min: 30, purpose: "product demo" };

// ---------- A. Privacy and directory ----------
check("directory loaded from database", employees.length >= 1);
check("no private columns reach the program", employees.every((e) => !("personal_phone" in e) && !("email" in e)));
{
  const { run } = newCall();
  const found = JSON.parse(await run("find_employee", { query: "billing problem" }));
  check("find_employee matches caller's need (billing -> Finance)", found.some((e) => e.department === "Finance"));
  check("find_employee result has no phone numbers", !/\+91|personal/i.test(JSON.stringify(found)));
  check("unknown person -> offer a message", (await run("find_employee", { query: "Elon" })).startsWith("No matching"));
}

// ---------- B. Input schemas ----------
{
  const { T } = newCall();
  check("unknown employee id rejected", !T.check_availability.parameters.safeParse({ employee_id: "e99", date: DATE, duration_min: 30, preferred_time: "any" }).success);
  check("bad date format rejected", !T.check_availability.parameters.safeParse({ employee_id: "e1", date: "tomorrow", duration_min: 30, preferred_time: "any" }).success);
  check("3-hour meeting rejected", !T.prepare_booking.parameters.safeParse({ ...booking, duration_min: 180, caller_name: "a", caller_company: "b" }).success);
}

// ---------- C. Booking gate ----------
{
  const { call, run } = newCall();
  check("confirm with nothing prepared is refused", (await run("confirm_booking", {})).startsWith("Nothing"));
  check("placeholder [name] refused", (await run("prepare_booking", { ...booking, caller_name: "[name]", caller_company: "[company]" })).startsWith("NOT"));
  call.onCallerSaid("Hi, I want a product demo");
  check("name the caller never said is refused", (await run("prepare_booking", { ...booking, caller_name: "Rahul Verma", caller_company: "Acme" })).includes("name"));
  call.onCallerSaid("I'm Rahul Verma");
  check("invented company is refused", (await run("prepare_booking", { ...booking, caller_name: "Rahul Verma", caller_company: "Tech Solutions Ltd" })).includes("company"));
  call.onCallerSaid("From Acme Corp");
  const prepared = await run("prepare_booking", { ...booking, caller_name: "Rahul Verma", caller_company: "Acme Corp" });
  check("valid details are prepared (not booked)", prepared.startsWith("NOT booked yet"));
  check("read-back uses natural date/time", /3:00 pm/i.test(prepared) && !prepared.includes(DATE));
  check("confirm before the caller answers is refused", (await run("confirm_booking", {})).includes("has not answered"));
  call.onCallerSaid("No, wait");
  check("caller saying 'No, wait' is refused", (await run("confirm_booking", {})).includes("not a clear yes"));
  // (The "yes" path is not run here because it writes to Google Calendar.)
}

// ---------- D. Message gate ----------
{
  const { call, run } = newCall();
  const msg = { employee_id: "e2", message: "Please call back" };
  check("message: name never said is refused", (await run("take_message", { ...msg, caller_name: "Rahul", callback_number: "9876543210" })).startsWith("NOT"));
  call.onCallerSaid("My name is Rahul");
  check("message: invented number is refused", (await run("take_message", { ...msg, caller_name: "Rahul", callback_number: "9876543210" })).includes("hasn't said that number"));
  call.onCallerSaid("It's 98765");
  check("message: too-short number is refused", (await run("take_message", { ...msg, caller_name: "Rahul", callback_number: "98765" })).includes("full phone number"));
}

console.log(`\n${passed}/${total} passed (${Math.round((passed / total) * 100)}%)`);
process.exitCode = passed === total ? 0 : 1;
