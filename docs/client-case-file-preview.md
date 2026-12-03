# Walshken immigration case file

Review branch `codex/walshken-client-portal`, based on `37567743f628188236bebe127c236c1c12368f4d`. The [Walshken Preview](https://walshken-git-codex-walshken-client-portal-martins-technologies.vercel.app) uses the isolated Walshken Casework QA Supabase project `zbnozakwjcpateogrzwm` with fictional QA records. The previous in-project QA schema shared extension-level database-job privileges, so the upgrade preflight rejected that target.

## Before and after

| Video requirement | Existing behavior verified | Gap | Case file upgrade |
| --- | --- | --- | --- |
| Unified applicant record | Verified customer accounts, profiles, case references, scoped case register | Staff could only create cases for registered customers. Billing, records, and progress were scattered. | Staff intake can create an applicant pending email verification, open a case, select an active catalog service and assign a coordinator. The case header and overview show identity, checklist, balances, follow-ups, and filing progress. Applicants can have multiple cases. |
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
- `20261205090001` through `20261205090400` are six additive case-file migrations. The QA upgrade script validates the migration ledger, scopes statements to `walshken_client_qa`, grants only the needed operations, and rejects partially staged or repeated upgrades. The Preview build verifies the restricted login, the case schema and the absence of production case and employee tables.
- Client requests run in a customer-restricted database transaction. Staff routes require an authenticated staff session and enforce current organization, role and case access. The bill and attachment APIs check access independently. The QA login is a non-owner without production case, employee or file-table access. Anonymous and browser-authenticated database roles have no grants on the new tables.
- Preview document originals are in the existing private QA object store. Access is validated on the server, version-bound and short-lived. The existing S3 adapter and account configuration are supported by the application.

## Endpoints

- `/api/client-casework` handles case register pagination, intake, assignment and private and reviewed updates.
- `/api/client-case-file` reads the scoped case summary and paginated history.
- `/api/client-case-lifecycle` stores filing evidence, service workflows, closure and reopening. Team permissions are recorded under casework.
- `/api/client-case-followups` handles scoped follow-ups and their configuration. The existing maintenance route processes reminders and overdue notices.
- `/api/client-documents/[action]` handles document templates, internal or shared uploads, secure previews and reviews.
- `/api/client-finance` and `/api/client-finance/staff` handle selected-case views, settlement, receipts and authorized corrections. Stripe settlement continues through `/api/client-finance/stripe`.

## Verification and manual review

`npm run typecheck`, `npm run build`, the 30-suite regression gate and `node ops/preview/build-case-file-upgrade.mjs verify` passed locally. The integrated overview suite exercises real API writes, storage authorization and customer-context RLS, including the 3-of-4 document and CAD 200/CAD 150/CAD 50 scenarios, filing linked to document versions, and closure/reopening. Local Chromium checks covered 1366, 768, 390 and 333 pixels, with actual QA staff MFA and applicant sessions.

Use a fictional applicant and QA staff account. Open **Client services → Client casework** and select a case. Use **Overview**, **Documents**, **Billing**, **Follow-ups**, and **Filing & closure** to complete the workflow. Compare the same applicant’s **My cases** view to confirm that it shows only applicant-visible activity.

### Preview integrations

Manual receipts and in-app updates use the QA database. Real online payment and refund confirmation require a Stripe Sandbox account and its registered Preview webhook. Signup and reset email delivery require a verified QA sender. Time-triggered follow-up notifications require an authorized Preview scheduler to call the existing maintenance endpoint. Government milestones are entered by authorized staff.
