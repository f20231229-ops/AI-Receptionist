// agent.mjs
// The voice pipeline for real phone calls:
//   caller's voice -> VAD -> STT (Deepgram) -> LLM (maya.mjs) -> TTS (Deepgram) -> caller hears it
// WHO Maya is (brain, instructions, tools) lives in maya.mjs.

import { cli, defineAgent, ServerOptions, voice } from "@livekit/agents";
import * as deepgram from "@livekit/agents-plugin-deepgram";
import * as silero from "@livekit/agents-plugin-silero";
import { fileURLToPath } from "node:url";
import { createLLM, createMayaAgent, GREETING } from "./maya.mjs";
import { trackLatency } from "./latency.mjs";

process.loadEnvFile(fileURLToPath(new URL(".env", import.meta.url)));

export default defineAgent({
  // Runs ONCE when the program starts: load the speech detector in advance
  prewarm: async (proc) => {
    proc.userData.vad = await silero.VAD.load();
  },

  // Runs for EVERY new call
  entry: async (ctx) => {
    const session = new voice.AgentSession({
      vad: ctx.proc.userData.vad,                              // is someone talking?
      stt: new deepgram.STT({ model: "nova-3" }),              // voice -> text
      llm: createLLM(),                                        // text -> reply (see maya.mjs)
      tts: new deepgram.TTS({ model: "aura-2-andromeda-en" }), // reply -> voice
      turnHandling: {
        // Turn detection ("has the caller finished?"):
        // - minDelay 600 ms: wait at least this much silence (stops mid-sentence cut-offs).
        // - maxDelay 1500 ms: if the turn-detector model is unsure, give up waiting after this.
        //   Measured: with maxDelay 4000, short answers like "Tomorrow." often waited the
        //   full 4 s, so replies took 4-7 s. Capping it is the biggest latency win.
        endpointing: { minDelay: 600, maxDelay: 1500 },
        // "vad" = simple interruption detection. The default ML-based detector
        // was too heavy for this laptop ("VAD inference is slower than realtime"),
        // which made turn-taking laggy and garbled.
        interruption: { mode: "vad" },
      },
    });

    // Record how long every reply takes (saved to latency.jsonl)
    trackLatency(session, ctx.job?.room?.name ?? ctx.room?.name ?? "call");

    await session.start({ agent: await createMayaAgent(session), room: ctx.room });
    await ctx.connect();

    // Speak first, like answering the phone
    session.generateReply({ instructions: GREETING });
  },
});

cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url) }));
