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

After the records resolve, verify `notify.walshken.com` in Resend. Create a sending-only API key restricted to this domain. Save the key as the sensitive, server-only `WALSHKEN_RESEND_API_KEY` and the verified sender address as `WALSHKEN_RESEND_FROM` in Vercel. Scope each variable to the intended deployment target. The sender address identifies outgoing mail and does not create a receiving mailbox. Existing Super Admin Resend settings remain supported, including an explicit disable. Leave branch Preview without shared sending credentials unless real test email is authorized.

The deployment's staff-email origin must be `https://www.walshken.com`. The application never puts its API key, session token, payroll values, or private notification body in an email. A recipient follows the secure portal link and signs in to view the notification.

Set `WALSHKEN_NOTIFICATION_EMAIL_ENABLED=1` in the target deployment to offer work-email alerts. Each employee with a work mailbox enables alerts in their own preferences. Opting out cancels pending delivery for that employee. The worker excludes disabled, suspended and ended accounts. Preview workflow notices cannot enter the production email queue.

For verified delivery status, configure a Resend webhook at the intended portal origin's `/api/email/resend` endpoint. Subscribe to `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained` and `email.failed`. Store its signing secret in `WALSHKEN_RESEND_WEBHOOK_SECRET` in the same deployment. The portal records the provider receipt ID, status and timestamps. The provider API's accepted state confirms a send request, while the signed delivery event confirms acceptance by the recipient's mail server.

The staff inbox and unread badge work independently of email. Employees may also enable generic desktop alerts per browser. These alerts require browser permission and an open workspace tab. The setting does not enable email or send workplace details to the operating system.

## Release limitation

DNS verification, a protected sending key, and a real authorized delivery/receipt check are still required before describing staff email as operational. The existing in-app notification workflow is independent of those steps. No paid subscription was purchased and no recipient was enrolled automatically.
