// db.mjs
// Everything that talks to the Supabase (PostgreSQL) database.
// Tables: employees (the staff directory) and messages (left by callers).

import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.loadEnvFile(fileURLToPath(new URL(".env", import.meta.url)));

const { SUPABASE_URL, SUPABASE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing SUPABASE_URL or SUPABASE_KEY in .env");

// One shared client (uses the SECRET key: this code runs on our server, never in a browser)
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// PRIVACY: the only employee columns this program ever asks for.
// personal_phone and email are NOT here, so they never leave the database.
const PUBLIC_COLUMNS = "id, name, role, department, handles";

// Last good copy of the directory, used if the database is unreachable
const CACHE_FILE = fileURLToPath(new URL("employees-cache.json", import.meta.url));

/**
 * loadEmployees: the active staff directory (public columns only).
 *
 * Called ONCE at the start of each call, so the conversation itself has no
 * database delay. If the database fails, falls back to the last good copy,
 * so Maya can still work.
 *
 * Output: array of { id, name, role, department, handles }
 */
export async function loadEmployees() {
  const { data, error } = await supabase
    .from("employees")
    .select(PUBLIC_COLUMNS)
    .eq("active", true) // people who left are not offered to callers
    .order("id");

  if (!error && data.length > 0) {
    writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2)); // refresh the backup copy
    return data;
  }

  console.error(`[db] Could not load employees (${error?.message ?? "no rows"}). Using cached copy.`);
  if (existsSync(CACHE_FILE)) return JSON.parse(readFileSync(CACHE_FILE, "utf8"));
  throw new Error("No employees available: database unreachable and no cached copy.");
}

/**
 * saveMessage: store a message left by a caller.
 * Input:  { employee_id, caller_name, callback_number, message }
 * Output: the new row (with its id), or throws on failure
 */
export async function saveMessage(row) {
  const { data, error } = await supabase.from("messages").insert(row).select().single();
  if (error) throw new Error(`Could not save message: ${error.message}`);
  return data;
}

/**
 * listMessages: messages for staff to read, newest first.
 * Joins the employee's name using the foreign key (employee_id -> employees.id).
 */
export async function listMessages(status = "new") {
  const { data, error } = await supabase
    .from("messages")
    .select("id, created_at, caller_name, callback_number, message, status, employees(name)")
    .eq("status", status)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data;
}

/** markMessageDone: staff mark a message as handled (status -> 'done'). */
export async function markMessageDone(id) {
  const { error } = await supabase.from("messages").update({ status: "done" }).eq("id", id);
  if (error) throw new Error(error.message);
}
