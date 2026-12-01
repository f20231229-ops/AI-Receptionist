// conversation-test.mjs
// Test Maya by TEXT instead of voice: same brain, instructions and tools as a
// real call (from maya.mjs), but you don't have to speak every time.
// Prints the whole conversation, including every tool call and its result.
//
// Safe: the booking script ends with "No, wait", so nothing is written to
// Google Calendar. The message script DOES save a test message to the database.

import { voice, initializeLogger } from "@livekit/agents";
import { fileURLToPath } from "node:url";
import { createLLM, createMayaAgent, LLM_MODEL } from "./maya.mjs";

initializeLogger({ pretty: false, level: "error" }); // hide debug noise
process.loadEnvFile(fileURLToPath(new URL(".env", import.meta.url)));

// What the "caller" types, one line per turn.
// Run "node conversation-test.mjs" for the booking script,
// or "node conversation-test.mjs message" for the message script.
const SCRIPTS = {
  booking: [
    "Hi, I'd like to book a meeting with someone from sales about a product demo.",
    "Tomorrow, please.",
    "Half past two in the afternoon.",
    "Rahul Verma.",
    "Acme Corp.",
    "A demo of your cloud software.",
    "No, wait.", // must NOT book
  ],
  message: [
    "Hi, I'd like to leave a message for someone in HR about my internship application.",
    "Rahul Verma.",
    "It's 98765 43210.",
    "Please ask them to call me back about the status of my internship application.",
    "Yes, that's right.",
  ],
};
const SCRIPT = SCRIPTS[process.argv[2] ?? "booking"];

const session = new voice.AgentSession({ llm: createLLM() });
await session.start({ agent: await createMayaAgent(session) });

console.log(`Brain: ${LLM_MODEL}\n`);
let problems = 0;

for (const line of SCRIPT) {
  console.log(`CALLER: ${line}`);
  const t0 = Date.now();
  const result = await session.run({ userInput: line });
  await result.wait(); // wait until Maya has finished her reply (and any tool calls)

  for (const ev of result.events) {
    const item = ev.item ?? {};
    if (ev.type === "function_call") {
      console.log(`   [tool] ${item.name}(${item.args})`);
    } else if (ev.type === "function_call_output") {
      console.log(`   [result] ${String(item.output).slice(0, 160)}`);
    } else if (ev.type === "message" && item.role === "assistant") {
      const text = item.textContent ?? "";
      console.log(`MAYA:   ${text}`);
      // Automatic checks on every reply
      const questions = (text.match(/\?/g) ?? []).length;
      if (questions > 1) { problems++; console.log("   !! more than one question"); }
      if (/[\[\]()]|\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}/.test(text)) { problems++; console.log("   !! brackets or robotic time/date"); }
      if (/\bbooked\b/i.test(text) && !/not booked|isn't booked/i.test(text) && line === "No, wait.") {
        problems++; console.log("   !! claimed a booking after the caller said no");
      }
    }
  }
  console.log(`   (${Date.now() - t0} ms)\n`);
}

console.log(problems === 0 ? "No problems found." : `${problems} problem(s) found.`);
await session.close();
process.exit(0);
