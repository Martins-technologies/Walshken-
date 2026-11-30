# Staff collaboration Preview

The feature candidate uses the existing Vercel staff QA branch and the isolated `walshken_role_qa` schema. The PostgreSQL adapter checks the expected schema and database login before opening a staff Preview connection. QA fixtures have no email addresses and stay in the QA schema. Production code and configuration need a separate release decision.

## Review the workflows

- Open **Messages** in two isolated browser sessions as different staff members. Send, reply, edit, react, and confirm that the receiver sees the update without refreshing. Read a visible message then bring the sender into focus to see the latest receipt.
- Assign an employee to a project with a standard Project conversation. Confirm assignment grants the intended access and unassignment removes the synchronized membership. Private and restricted channels retain their own explicit membership.
- Attach an existing private document or upload a supported format from Messages. Check that access follows membership and the document policy. A file subject to mandatory scanning is unavailable until it receives a clean verdict.
- Use **Find a page** to search authorized records. Try message text, people, projects, tasks, documents and meetings.
- In **Staff governance**, create a custom role, assign it to an active Employee account, and apply a feature or action denial. Re-sign in after a role assignment. Check that a department denial also rejects the direct API action. To control Super Admin private-content review, record the organizational policy and an individual review reason.
- Create a staff member without work email. Hand off the temporary password privately, use the fallback employee ID or username, and replace the temporary password before sign-in. Super Admin and Admin require an authenticator. Enrollment revokes the setup session, and recovery revokes the recovered account's sessions.
- Use Calls for meeting schedules and LiveKit meetings. Authorized hosts can generate expiring guest invitations. Provider acceptance, delivery reports, and recording playback are separate verification steps.

## Stage the database before enabling flags

The collaboration migrations are additive except that employee email becomes optional. They add conversation metadata, member preferences, reports, moderator assignments, reactions-independent receipt state, chat presence, short-lived typing, retry-safe request keys, event cursors, feature rules, role memberships, private file bindings and mail receipts. The existing conversation, message, employee, session, project, notification, document and meeting tables remain in use.

Preview flags use `WALSHKEN_WORKSPACE_ROLES_ENABLED`, `WALSHKEN_STAFF_PREVIEW_SCHEMA`, `WALSHKEN_STAFF_IDENTITY_ENABLED`, `WALSHKEN_STAFF_CHAT_REALTIME_ENABLED`, `WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED`, `WALSHKEN_CHAT_DOCUMENT_UPLOADS_ENABLED`, `WALSHKEN_PROJECT_CHANNEL_SYNC_ENABLED` and `WALSHKEN_STAFF_INSTANT_CALLS`. Database runtime grants and RLS policies must be scoped to the deployment's schema and organization. Apply the schema before enabling any feature flag. Keep the protected media provider and recording credentials in their existing configuration.

Review [Resend setup](notification-email-setup.md) for server-only credentials, verified sender requirements and delivery callbacks. Browser notifications are optional while the workspace is open. Teams history import and external calendar synchronization require separate authorized integrations.
