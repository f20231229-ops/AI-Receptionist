// latency.mjs
// Measures RESPONSE TIME: from the moment the caller stops speaking
// to the moment Maya starts speaking. This is the delay a caller actually feels.
//
// Each reply is saved as one line in latency.jsonl, so latency-report.mjs can
// calculate the median and worst-case numbers across many calls.

import { voice } from "@livekit/agents";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LOG_FILE = fileURLToPath(new URL("latency.jsonl", import.meta.url));
const E = voice.AgentSessionEventTypes;

/**
 * trackLatency: listen to one call's events and record every reply's delay.
 *
 * Input:  session - the AgentSession for this call
 *         callId  - a label for this call (e.g. the room name)
 *
 * What it measures per reply:
 *   totalMs  - caller stopped talking -> Maya's voice starts   (the headline number)
 *   eouMs    - time spent deciding the caller had finished      (turn detection)
 *   llmMs    - time until the brain produced its first word     (LLM "time to first token")
 *   ttsMs    - time until the first audio was ready             (TTS "time to first byte")
 *   usedTool - whether a tool (calendar etc.) ran in between   (these turns are slower)
 */
export function trackLatency(session, callId) {
  let userStoppedAt = null; // when the caller last stopped speaking (ms)
  let parts = {};           // the breakdown for the current reply

  // 1. Caller stops talking -> start the stopwatch with a fresh breakdown
  session.on(E.UserStateChanged, (ev) => {
    if (ev.oldState === "speaking" && ev.newState === "listening") {
      userStoppedAt = ev.speechTimestamp ?? ev.createdAt ?? Date.now();
      parts = { usedTool: false };
    }
  });

  // 2. Collect the breakdown from LiveKit's metrics (first value of each kind).
  //    Writes into whichever `parts` object is current, so metrics that arrive a
  //    little AFTER Maya starts speaking (TTS often does) still get recorded.
  session.on(E.MetricsCollected, ({ metrics: m }) => {
    // Some metrics report -1 when a value is unknown; skip those
    const ok = (v) => typeof v === "number" && v >= 0;
    if (m.type === "eou_metrics") {
      if (ok(m.endOfUtteranceDelayMs)) parts.eouMs ??= Math.round(m.endOfUtteranceDelayMs);
      if (ok(m.transcriptionDelayMs)) parts.sttMs ??= Math.round(m.transcriptionDelayMs); // speech-to-text finishing
    }
    if (m.type === "llm_metrics" && ok(m.ttftMs)) parts.llmMs ??= Math.round(m.ttftMs);
    if (m.type === "tts_metrics" && ok(m.ttfbMs)) parts.ttsMs ??= Math.round(m.ttfbMs);
  });

  session.on(E.FunctionToolsExecuted, () => {
    if (userStoppedAt !== null) parts.usedTool = true;
  });

  // 3. Maya starts speaking -> stop the stopwatch.
  //    Save 2 seconds later, so late-arriving metrics are included.
  session.on(E.AgentStateChanged, (ev) => {
    if (ev.newState !== "speaking" || userStoppedAt === null) return;
    const totalMs = Date.now() - userStoppedAt;
    userStoppedAt = null;
    if (totalMs < 0 || totalMs > 30000) return; // ignore nonsense (e.g. clock glitches)

    const thisReply = parts; // keep a reference: a new turn creates a new `parts`
    setTimeout(() => {
      const row = { at: new Date().toISOString(), callId, totalMs, ...thisReply };
      appendFileSync(LOG_FILE, JSON.stringify(row) + "\n");
      console.error(
        `[latency] ${totalMs} ms total` +
        ` (turn ${row.eouMs ?? "?"}, of which STT ${row.sttMs ?? "?"} + brain ${row.llmMs ?? "?"} + voice ${row.ttsMs ?? "?"})` +
        (row.usedTool ? " [tool]" : "")
      );
    }, 2000);
  });
}
