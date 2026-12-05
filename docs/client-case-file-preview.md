# Walshken immigration case file

Review branch `codex/walshken-client-portal`, based on `37567743f628188236bebe127c236c1c12368f4d`. While hosted casework QA is paused, the [Walshken Preview](https://walshken-git-codex-walshken-client-portal-martins-technologies.vercel.app) can build and display the paused status. Staff sign-in, client sign-in, casework, and database-backed settings require an authorized, data-less database branch under the original **Walshken** Supabase project `ssggjxyexwkshtcypsaq`. The existing shared QA schema inherits database-job privileges, so the connected Preview preflight rejects that target.

## Before and after

| Video requirement | Existing behavior verified | Gap | Case file upgrade |
| --- | --- | --- | --- |
| Unified applicant record | Verified customer accounts, profiles, case references, scoped case register | Staff could only create cases for registered customers. Billing, records, and progress were scattered. | Staff intake can create an applicant pending email verification, open a case, select an active catalog service and assign a coordinator. The case header and overview show identity, checklist, balances, follow-ups, and filing progress. Applicants can have multiple cases. |
| Website enquiries | Public enquiry queue and account-bound legacy requests | Website messages and their case follow-through lived separately | A Super Admin can open an enquiry in Casework, confirm the applicant and create or link the case. The original record keeps its message, date and status, with a single audited case link. |
| Case team | One active representative, assignment history and department-scoped administration | No additional file-level team members or separate finance grant | Scope administrators can assign and revoke team members. A separate finance grant controls case billing visibility. Existing case conversation permissions continue to apply. |
| Document checklist | Private versioned uploads, request linking, raster previews, expiry review, retention and disposal | No reusable checklist, staff upload or distinct review stages | Staff can apply service/application checklists, add requirements, upload client-visible or staff-only files and record verification, rejection, replacement or expiry. Client-visible comments and private review notes are stored separately. |
| Case payments | Case invoices, Stripe Checkout and signed webhook confirmation, payment plans, receipts and agreement signatures | No audit-backed manual payment or common case totals | Staff can record verified offline receipts, record partial payments and correct manual entries by reversal. Totals are grouped by currency and use integer minor units. Reversals preserve the original record. |
| Follow-up assignments | Staff tasks, calendar, notifications, and client-facing action requests | No timed internal follow-ups tied to case access | Case-scoped follow-ups support assignee, due date and timezone, reminders, priorities, instructions, state, reassignment and completion history. Tasks and Calendar show the same records within case scope. |
| Case timeline | Staff audit, published case updates, journey milestones | No consolidated activity view | Latest activity and paginated history combine actual source records. Staff history includes internal follow-ups, filing and audit activity. The applicant projection selects approved case content and safe document, finance and closure events. |
| Filing and updates | An approved update could carry a published submission date | No structured filing evidence or recorded decisions | Staff record submission method, date, reference, acknowledgement, supporting document version, requests, decisions and due dates. Proposed applicant wording goes through the existing independent review. |
| Case closure | Status controls could mark a case closed | No configured checklist or reopen evidence | Scope-authorized staff can close or reopen, with revision checks, closure reason, notes, audit history and configured evidence requirements. Closed records stay searchable. |
| Client self-service | Applicant dashboard, cases, uploads, messages, invoices, agreements and progress | Modules did not share a clear case summary | My cases shows verified requirements, amounts by case and the approved timeline. Links open the selected case’s checklist or billing. |
| Administration | Website service catalog, workflow stage management, role/access rules and privacy policy settings | Case-specific controls were spread across modules | Portal settings include service workflows and closure policy, and follow-up types and priorities. The case Documents tab includes template management. Existing settings continue to control legal holds, retention and access. |

## Data and access boundaries

- `client_cases` and `customers` remain the applicant and case sources. Existing document, invoice, agreement, staff and notification records are reused. New relations hold team memberships, filing evidence, closure history, document templates, private review notes, manual receipts and reversals, follow-ups, and workflow settings.
- `20261205090001` through `20261205090400` are the original six additive case-file migrations. `20261205090401` adds the audited website enquiry link. The QA upgrade script validates the migration ledger, scopes statements to `walshken_client_qa`, grants only the needed operations, and rejects partially staged or repeated upgrades. The Preview build verifies the approved database-branch reference, installed schema, restricted server login, and separation from shared database privileges.
- Client requests run in a customer-restricted database transaction. Staff routes require an authenticated staff session and enforce current organization, role and case access. The bill and attachment APIs check access independently. The QA login is a non-owner without production case, employee or file-table access. Anonymous and browser-authenticated database roles have no grants on the new tables.
- Preview document originals are in the existing private QA object store. Access is validated on the server, version-bound and short-lived. The existing S3 adapter and account configuration are supported by the application.

## Endpoints

- `/api/client-casework` handles case register pagination, website enquiry intake and linking, assignment and private and reviewed updates.
- `/api/client-case-file` reads the scoped case summary and paginated history.
- `/api/client-case-lifecycle` stores filing evidence, service workflows, closure and reopening. Team permissions are recorded under casework.
- `/api/client-case-followups` handles scoped follow-ups and their configuration. The existing maintenance route processes reminders and overdue notices.
- `/api/client-documents/[action]` handles document templates, internal or shared uploads, secure previews and reviews.
- `/api/client-finance` and `/api/client-finance/staff` handle selected-case views, settlement, receipts and authorized corrections. Stripe settlement continues through `/api/client-finance/stripe`.

## Verification and manual review

`npm run typecheck`, `npm run build`, the 30-suite regression gate and `node ops/preview/build-case-file-upgrade.mjs verify` passed locally. The integrated overview suite exercises real API writes, storage authorization and customer-context RLS, including the 3-of-4 document and CAD 200/CAD 150/CAD 50 scenarios, filing linked to document versions, and closure/reopening. Local Chromium checks covered 1366, 768, 390 and 333 pixels, with actual QA staff MFA and applicant sessions.

Once hosted QA is provisioned, use a fictional applicant and QA staff account. Open **Client services → Client casework** and select a case. Use **Overview**, **Documents**, **Billing**, **Follow-ups**, and **Filing & closure** to complete the workflow. Compare the same applicant’s **My cases** view to confirm that it shows only applicant-visible activity.

### Hosted QA setup

Set `WALSHKEN_PREVIEW_DATABASE_PAUSED=1` on the casework Vercel Preview branch while hosted QA is unavailable. This builds the application without a database connection or provider checks. It also blocks the runtime database adapter and shows an unavailable status in both portals.

Verify the Supabase branch belongs to the existing Walshken project before configuring the connected deployment. Provision the private QA schema with fictional data and ensure jobs and integrations on that branch are isolated. Set the verified branch reference as `WALSHKEN_CASE_FILE_QA_BRANCH_REF` along with the restricted, TLS-verified `DATABASE_URL` on the casework Vercel Preview branch only. Remove the paused setting before redeploying. The Vercel build checks the exact connection target and database grants before it serves the connected upgrade.

### Production release

Run `node ops/production/build-case-file-release.mjs verify` before generating the production SQL with `node ops/production/build-case-file-release.mjs sql`. Apply the generated bundle as one managed Supabase migration on the original Walshken project. After checking the production runtime grants, enable `WALSHKEN_CASE_FILE_ENABLED=1` for Production. Existing LiveKit, private document and recording storage, and the calling maintenance job are reused. The maintenance job also processes Casework reminders.

Set the client-specific malware scanning flag to `0` if scanning has been explicitly deferred. Existing private storage permissions, file validation and preview controls still apply. Resend can be connected later under **Integrations** using a verified sender and API key. For live Stripe checkout, the deployment must allow `WALSHKEN_STRIPE_MODE=live`. A Super Admin can then save live keys and register the shown webhook.

### Preview integrations

Manual receipts and in-app updates are available in the case file. Super Admin manages external services under **Integrations**.

- **Resend** uses a sending API key and a verified sender address. Saving an enabled connection makes it available to signup verification, password reset, staff access email, and notification delivery. A registered Resend webhook and its signing secret provide delivery and bounce status. Scheduled notifications still need the reminder worker to run.
- **Stripe** uses sandbox credentials in Preview. Save the secret API key and webhook signing secret, then register the displayed webhook URL and events in Stripe. The checkout uses the saved settings and records payments only after verification. A protected Preview needs authorized access for the webhook sender.
- **Preview reminders** registers the scheduled job when Super Admin saves and enables the cron-job.org connection. For a protected Preview, include the automation bypass secret. Use the first successful run in the Integrations panel to verify that the scheduler reaches Walshken.
