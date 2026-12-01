// messages.mjs
// For NovaTech staff: see the messages Maya has taken (from the database).
//
//   node messages.mjs           -> show new messages, newest first
//   node messages.mjs done 5    -> mark message #5 as handled
//   node messages.mjs all-done  -> show handled messages

import { listMessages, markMessageDone } from "./db.mjs";

const [command, id] = process.argv.slice(2);

if (command === "done") {
  if (!/^\d+$/.test(id ?? "")) {
    console.log("Usage: node messages.mjs done <message number>");
    process.exitCode = 1;
  } else {
    await markMessageDone(Number(id));
    console.log(`Message #${id} marked as done.`);
  }
} else {
  const status = command === "all-done" ? "done" : "new";
  const messages = await listMessages(status);

  for (const m of messages) {
    const when = new Date(m.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
    console.log(`#${m.id}  [${when}]  For ${m.employees?.name ?? "?"}, from ${m.caller_name} (call back ${m.callback_number})`);
    console.log(`     "${m.message}"\n`);
  }
  console.log(messages.length === 0 ? `No ${status} messages.` : `${messages.length} ${status} message(s)`);
}
// No process.exit(): letting Node finish on its own avoids a harmless but ugly
// "Assertion failed ... async.c" message on Windows.
