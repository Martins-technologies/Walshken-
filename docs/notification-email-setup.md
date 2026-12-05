# Staff notification email activation

Prepared on 25 November 2026 for the existing Walshken project. In-app notifications continue to work. Email delivery requires the sender setup below and each recipient's explicit notification preference. Existing notifications are not backfilled.

## Sender and DNS

A dedicated sending domain, `notify.walshken.com`, has been created in the connected Resend account within its existing three-domain allowance. The domain is **pending DNS verification**. Sending uses the existing account, US East region, enforced TLS, and no open or click tracking. No email was sent during this setup.

The authoritative DNS nameservers are `ns17.domaincontrol.com` and `ns18.domaincontrol.com`. Vercel reports this as an externally managed domain. The available connections do not provide access to its GoDaddy DNS zone.

Add these exact records in the `walshken.com` DNS zone. Host names below are relative to that zone; use DNS-only records. The new return-path records belong to `send.notify`, not the company's root mail domain. Preserve existing website and mailbox records. If a TXT SPF record already exists at the same host, merge its mechanisms into one SPF record rather than creating a second one.

| Type | Host | Value | Priority | TTL |
| --- | --- | --- | --- | --- |
| TXT | `resend._domainkey.notify` | See the complete DKIM value below | — | Auto/default |
| MX | `send.notify` | `feedback-smtp.us-east-1.amazonses.com` | 10 | Auto/default |
| TXT | `send.notify` | `v=spf1 include:amazonses.com ~all` | — | Auto/default |
| CNAME | `rsend.notify` | `send.forge.rmta.net` | — | Auto/default |

Complete DKIM TXT value, supplied by Resend:

```text
p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC9XzyxeFrl2uKRh9bEFB5kw+s7YrSaYdFPVX4aJcZrIrp1dLjl1yI8xDyEBdFXGIAXMqhKFD9nHTHP9EyVPclk2OsyaYDGQGZklXqNwdK5Q8qEJrBmgGnMM3K/TQp+4jnT+s6G8Qk9laWo1SmeQ1vNytNQgMhxMza47zQktPtUzwIDAQAB
```

The DKIM value is a public DNS verification key, not an API credential.

Use the SPF, DKIM and return-path values shown by the company's Resend account if it uses a different sending domain or region. Review the domain's existing DMARC policy with the DNS owner and use the provider's guidance before adding a record or changing enforcement. The sending domain must show Verified in Resend before a real delivery test.

## Activation

After the records resolve, verify `notify.walshken.com` in Resend. Create a sending-only API key restricted to this domain. The sender address identifies outgoing mail. It does not create a receiving mailbox.

In **Staff → Integrations → Resend**, enter the **Sending API key** and **Verified sender address**, then choose **Save credentials**. New connections default to enabled. **Send Resend test** checks the sender with Resend's simulated test address. The same saved sender is used for client signup and recovery, staff access codes, notifications and authorized guest meeting email. External meeting invitations must be enabled and allowed by organization policy.

The server-only `WALSHKEN_RESEND_API_KEY` and `WALSHKEN_RESEND_FROM` variables can supply a fallback sender where those settings already exist. A saved disabled integration takes precedence. Staff alerts activate after a sender is saved in Integrations. `WALSHKEN_NOTIFICATION_EMAIL_ENABLED=1` also enables the work-email alerts interface for deployments using the fallback sender, while an explicit `0` pauses staff alert delivery. Recipients with a work mailbox choose their own preferences. Opting out cancels pending delivery for that employee. The worker excludes disabled, suspended and ended accounts. Preview workflow notices cannot enter the production email queue.

Subscribe to `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained` and `email.failed` when registering a delivery status webhook. For client notifications, use `/api/client-email/resend` and save that endpoint's signing secret under Resend in Integrations. For staff delivery history, use `/api/email/resend` and save that endpoint's signing secret in the deployment's `WALSHKEN_RESEND_WEBHOOK_SECRET`. The delivery history records the provider receipt ID, status and timestamps. A signed delivery event confirms acceptance by the recipient's mail server.

The staff inbox and unread badge work independently of email. Employees may also enable generic desktop alerts per browser. These alerts require browser permission and an open workspace tab. The setting does not enable email or send workplace details to the operating system.

Preview emails use their Preview hostname. Set the production staff-email origin to `https://www.walshken.com` for external invitations. Notification email includes a secure portal link and the recipient signs in to view the update. Scheduled reminders and retry delivery run through the authorized background worker.

## Release limitation

DNS verification, a protected sending key, and a real authorized delivery/receipt check are still required before describing staff email as operational. The existing in-app notification workflow is independent of those steps. No paid subscription was purchased and no recipient was enrolled automatically.
