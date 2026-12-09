// Run: npx tsx tests/gorbi-relay.test.ts
// What the persona is handed to speak: plain text, and never a phone number
// (Nuance ends the call when a tool result carries one).
import assert from "assert/strict";
import { speakable, withoutPhoneNumbers } from "../client/src/lib/gorbi-relay";

const N = "the number in the chat";
for (const phone of ["+1 415 555 0134", "(415) 555-0134", "415-555-0134", "+49 30 1234567", "4155550134"]) {
  assert.equal(withoutPhoneNumbers(`Call ${phone} now`), `Call ${N} now`, phone);
}
for (const keep of ["2026-12-09 14:00", "12/09/2026", "at 9 and 12", "room 101", "$1,250", "10:30 - 11:15", "2026-12-09 1400"]) {
  assert.equal(withoutPhoneNumbers(keep), keep, keep);
}

assert.equal(
  speakable("## Tomorrow\n- **9:00** standup\n- 14:00 dentist, [map](https://maps.example/x)\n\nCall them on 415-555-0134."),
  `Tomorrow\n9:00 standup\n14:00 dentist, map\n\nCall them on ${N}.`,
);
assert.equal(speakable("See https://example.com/a?b=c for more"), "See (link in the chat) for more");
const code = speakable("```\nrm -rf x\n```\nDone");
assert.ok(code.startsWith("(code in the chat)") && code.endsWith("Done") && !code.includes("rm"), code);
assert.ok(speakable("x".repeat(5000)).endsWith("The rest is in the chat."));
console.log("gorbi-relay: ok");
