import test from "node:test";
import assert from "node:assert/strict";
import { conversationIdentity, CONVERSATION_META } from "../dist/identity.js";
test("Provider-neutral metadata preserves existing ChatGPT identities and rejects malformed context", () => {
  assert.equal(
    conversationIdentity({ [CONVERSATION_META]: "owner/chat" }),
    conversationIdentity({ "openai/session": "owner/chat" }),
  );
  assert.notEqual(
    conversationIdentity({ [CONVERSATION_META]: "a" }),
    conversationIdentity({ [CONVERSATION_META]: "b" }),
  );
  for (const value of [null, {}, "", " ", "x".repeat(1025)])
    assert.equal(
      conversationIdentity({ [CONVERSATION_META]: value }),
      undefined,
    );
  assert.equal(
    conversationIdentity({
      [CONVERSATION_META]: {},
      "openai/session": "valid",
    }),
    undefined,
  );
});
