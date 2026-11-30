# Staff messaging review

The review uses the `codex/walshken-role-qa` Vercel Preview and the `walshken_role_qa` Supabase schema. The preview connection verifies both the isolated runtime login and schema before serving staff data. Production retains its own database role and provider settings.

## Review staff workflows

- Use two staff sessions to send and read messages, check named receipts, and verify that switching between a chat and its thread retains the correct draft. Leave a conversation open through a stream reconnect while reading older messages.
- Mark a message unread and check that the sender's original read receipt remains unchanged. Test saved messages, followed threads, activity preferences, reminders, and scheduled messages. Remove a sender from a channel before their scheduled send and verify that the pending message is held.
- Search as at least two roles using sender, date, mentions, and attachment filters. Revoke access to a private document or channel and verify that it disappears from search and shared content.
- Share multiple files from the same conversation. Check upload limits, supported previews, membership revocation, and authorization to open each file. Use review data only.
- Join or leave a discoverable team. Check that a private or archived team cannot be accessed through search, old links, or a direct API request.
- Start an authorized audio or video call from a chat. Check that meeting chat follows the meeting roster and that removing a participant also revokes their chat access.
- Check the inbox on desktop, tablet, and phone widths. Test search, dialogs, keyboard focus, chat history, draft handling, and the composer with the mobile keyboard open.

## Background notifications

The service worker is scoped to the staff portal. Alerts contain a generic notice and an opaque notification identifier. They contain no sender names, chat content, or private links. Registration requires browser permission and a signed-in staff session. Signing out, suspension, session expiry, or revoked notification access ends delivery for that subscription.

Generate a dedicated VAPID key pair for each environment. Set `WALSHKEN_STAFF_PUSH_PUBLIC_KEY`, sensitive `WALSHKEN_STAFF_PUSH_PRIVATE_KEY`, and `WALSHKEN_STAFF_PUSH_SUBJECT` as the operator mailto contact. Keep the existing server-side encryption configuration. Set the keys only after applying the target schema migration and its runtime permissions. The authenticated maintenance endpoint processes the queue, message schedules, and reminders. Configure a dedicated Preview scheduler to exercise time-based features in Preview. Upgrading or replacing the VAPID key requires users to subscribe again.

## Provider acceptance

- Resend needs the company's verified sending domain, sender mailbox identity and scoped sending key, plus signed webhook configuration for delivery status. See [Resend setup](notification-email-setup.md). In-app delivery works separately.
- Test real LiveKit audio, video, screen shares, reconnect, and consented playback on separate devices with the configured provider before rolling out to all employees.
- Malware scanning requires the previously documented private scanner service. File-format validation and authorization continue to apply while scanning is deferred.
- Importing Teams history requires authorized access to the Microsoft tenant or a sanctioned export, with a mapping for existing identities, chat membership, files, and retention rules. External calendar synchronization also needs an approved provider connection.
