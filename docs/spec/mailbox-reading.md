# Mailbox reading

Mailbox reading lets each member connect their own mailbox, so mail exchanged with portfolio
companies reaches Inbound without forwarding. It is off for every fund until an admin turns it on
(Settings → Mailbox reading), and then each member decides for their own mailbox.

## What is read

For each new message the app reads the sender and recipients first. It downloads the message only
when one of them is:

- a company contact (a company's contact emails, or its contacts list where the install has one),
- an address on a portfolio company's own domain (from contact addresses and company websites;
  shared providers such as gmail.com never count, nor the fund's own domain), or
- an authorized sender (as the sender).

Everything else is left where it is and nothing of it is stored. Mail in Sent counts as the
member's own (it can become an interaction); mail received is handled like forwarded mail. A
message in two members' mailboxes is taken once.

Disconnecting stops reading, revokes the sign-in where the provider allows it, and deletes the
stored token. Mail already taken stays in Inbound, where it can be deleted.

## Google (Gmail and Google Workspace)

Uses the deployment's Google OAuth client (Settings → Outbound email, or `GOOGLE_CLIENT_ID` /
`GOOGLE_CLIENT_SECRET`).

1. In Google Cloud, enable the **Gmail API** for the client's project.
2. Add the redirect URI `https://<your app>/api/mailbox/connect/google/callback` to the OAuth client.
3. Add the scope `https://www.googleapis.com/auth/gmail.readonly` to the consent screen.

`gmail.readonly` is a restricted scope. If every member is in one Google Workspace organization,
set the consent screen's user type to **Internal**: no Google verification or security assessment
is needed. An **External** app in testing works for up to 100 named test users, but Google expires
their sign-ins every seven days, so members reconnect weekly. Publishing an External app with this
scope needs Google's verification and a yearly security assessment.

## Microsoft 365

Uses the deployment's Entra app registration (Settings → Outbound email, or `MICROSOFT_CLIENT_ID`
/ `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT_ID`).

1. Add the redirect URI `https://<your app>/api/mailbox/connect/microsoft/callback` (Web platform).
2. Add the delegated Microsoft Graph permission **Mail.Read** (with `offline_access`, `User.Read`).
3. Most tenants let only admins approve apps that read mail: an IT admin grants admin consent once
   for the organization. Until then members see a message asking for it.

## New mail: daily, or within minutes

A daily job reads every connected mailbox. It is started by the daily tick only when some mailbox
is connected, carries on any backfill, and renews push.

- **Gmail push (optional).** Create a Pub/Sub topic, grant `gmail-api-push@system.gserviceaccount.com`
  the Publisher role on it, and add a push subscription to
  `https://<your app>/api/mailbox/push/gmail?token=<secret>`. Set `GMAIL_PUBSUB_TOPIC` to the topic's
  full name and `GMAIL_PUBSUB_TOKEN` to the same secret.
- **Outlook push.** Automatic on an https deployment: the app keeps a Graph subscription on each
  connected inbox and renews it daily.

Without push, "Check now" in Settings (or `mailbox_check` over MCP) reads a mailbox on demand.

## Deal intake mailbox

One mailbox per fund can be connected as the fund's **deal intake mailbox**, such as `deals@` on the
fund's own domain. It gives the fund a pitch address on its own domain without a forward and without
pointing the domain's MX records anywhere new (pointing the root domain at an inbound provider would
take over all company mail).

- An admin connects it in **Settings → Deal intake mailbox**, and only admins see its state or
  change it. Members see its address, which the Deals page shows in place of the inbound address.
- Every message the mailbox receives is taken and goes through the same pipeline as mail sent to
  the inbound address (deal intake when the fund has it on). The portfolio filter above does not
  apply, since pitches come from people the fund doesn't know yet. Its Sent folder, and copies of
  its own replies, are never read. Use a mailbox that only receives pitches.
- It does not depend on the *Mailbox reading* switch, which governs members' own mailboxes.
- **Google:** sign in as the intake account itself. A Google Group has no mailbox to read, so the
  address must be a user account.
- **Microsoft 365:** either sign in as the mailbox, or name a **shared mailbox** (no licence needed)
  and sign in as someone with Full Access to it. A shared mailbox needs the extra delegated Graph
  permission **Mail.Read.Shared** on the app registration; the app checks access before saving.
- It signs in through the same callbacks as members' mailboxes, so there are no new redirect URIs.
  Push, the daily read, *Check now* and reading older mail work as for members' mailboxes.
- Over MCP: `mailbox_status` (members see the address, admins its state), and for admins
  `mailbox_intake_check`, `mailbox_intake_backfill` and `mailbox_intake_disconnect`.

Stored in `mailbox_connections` with `purpose = 'intake'` (and `mailbox_address` for a shared
mailbox), from `20261219170000_mailbox_intake.sql`.
