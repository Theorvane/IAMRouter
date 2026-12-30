# Playground client-held opt-in session memory

Issue `#1306` (`THE-290` PR 4). Plan: [1306-playground-session-memory](../docs/plans/1306-playground-session-memory.md).

## Contract

- **Erasure and conflicts:** Verify removal, try an empty replacement if needed and warn when neither can be confirmed. A conflicting delete keeps the chat visible and offers reload before retry. Labeled API key assignments count as credential patterns. Update the notice when eligibility changes.

- **Consent and failures:** Only nonblank string identities qualify. Account replacement clears the old session. Updates require the current saved revision. Deletion removes the record before rewriting survivors. Unverified writes turn memory off and show a notice.
- **Live state:** Hydrate conversations once per session. Skip entire chats containing recognizable credential patterns in titles, instructions, messages or attachments with a local notice. This heuristic cannot identify arbitrary secrets. Keep live drafts and requests intact.

- **Default off:** Before opt-in, the only possible write is an empty replacement during defensive erasure if reads are blocked. Both signed-out views warn when erasure cannot be confirmed. No shared global key is used; storage requires a signed-in principal and is scoped by encoded origin and principal scope (`iamrouter.playground.v2:<origin>:<principal>`). Browser storage is origin-partitioned.
- **Immediate wipe:** turning opt-in off, Clear/Delete of conversations, explicit saved-chat deletion, sign-out/401/session clear, and malformed stored payload cleanup remove the scoped key.
- **Stored content:** only non-secret Playground preferences and bounded conversation memory: at most `50` conversations and `524,288` bytes. Persisted turns are whitelisted chat-completion messages (`role: user|assistant`, string `text`) built from successful turns; attachments are stored only as combined message content. API keys, bearer tokens, auth cookies, secret headers, provider-specific blobs and request traces are never stored.
- **Restore validation:** restore checks byte size before JSON parsing, requires `optIn: true`, validates conversation/turn shapes and chat roles/content, rejects duplicate IDs and discards malformed or oversized payloads safely by removing the scoped key without crashing Playground. Playground never sends provider-specific fields when replaying across model switches.
- **No extra model calls:** oversize conversations continue to fail with the existing clear context-limit notice before any `/management/v1/playground/test` request. No hidden summarization calls, silent truncation, DB migrations (`001`–`022` untouched), billing/quota/reservation/pricing changes, or retired `openrouter` changes are introduced.
