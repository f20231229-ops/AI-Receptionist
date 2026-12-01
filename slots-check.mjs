import { findFreeSlots } from "./slots.mjs";

const date = "2026-12-02"; // an upcoming weekday (Wednesday)

// Test 1: 30-minute meeting -> expect every half hour, 09:30 ... 18:00
console.log("Priya, 30 min:", (await findFreeSlots("e1", date, 30)).join(", "));

// Test 2: 60-minute meeting -> expect the list to stop at 17:30
//         (a 18:00 start would end at 19:00, after closing)
console.log("Priya, 60 min:", (await findFreeSlots("e1", date, 60)).join(", "));

// Test 3: Sunday -> expect [] because the office is closed
console.log("Sunday:", await findFreeSlots("e1", "2026-12-06", 30));
