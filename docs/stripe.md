# Verified revenue from Stripe

A project's owner can connect their Stripe account, and Hack a Track then shows what the project earns, read from Stripe itself. This is the only revenue that can count on the [leaderboard](leaderboard.md). Sales a project reports about itself are a separate, unverified figure; see [setup.md](setup.md).

There is no Hack Club Stripe account involved and nothing to approve at Stripe. The owner creates a read-only key in their own account and pastes it in. Hack a Track uses it to read payments, and can do nothing else with it.

## Connecting

Only a project's owner can connect, replace the key, re-import or disconnect. An admin viewing a shared project cannot.

1. Open the project's **Settings** and find **Verified revenue from Stripe**.
2. Follow the link. It opens Stripe's key page with the name and permissions already filled in: **Read** on **Charges** and **Disputes**, and nothing else. Press **Create key** without changing them.
3. Paste the key (it starts with `rk_live_`) and press **Connect Stripe**.

Hack a Track then reads the last 30 days of payments. The section shows "Importing" until that finishes.

What is refused, and why:

| You paste | What happens |
|---|---|
| A full secret key (`sk_...`) | Refused without being sent anywhere or saved. Delete it at Stripe: it has been typed into a web page |
| A test-mode key (`rk_test_...`) | Refused. Only live payments are revenue |
| A restricted key that is allowed to create charges | Refused and not saved |
| A key Stripe rejects, or one that cannot read charges and disputes | Refused, with the reason |
| A key for an account already connected to another project | Refused. An account connects to one project, so no payment is counted twice |

Hack a Track cannot ask Stripe for the full list of what a restricted key is allowed to do. It checks three things: that the key is a restricted one, that it can read charges and disputes, and that it cannot create charges. The last is found out by sending Stripe a request to create a charge with nothing in it. Such a request cannot create anything, and Stripe refuses it at once for a key without that permission. A key from the link passes all three. Other write permissions are not tested, so do not add any.

## What is stored

For the connection:

- The key, encrypted with a secret that is not in the database. It is never shown again; the settings page shows its last four characters.
- The Stripe account ID, if the key is allowed to read it.
- When the account was connected and last read.

For each successful live payment:

- Its Stripe charge ID
- Amount, amount refunded, amount disputed
- Currency and time
- The US dollar exchange rate on the day it was made

Never stored, and never logged: customer names, email addresses, card or payment method details, descriptions, or anything else Stripe returns. One function reads a Stripe charge, and it returns only the fields above.

## How the figures are computed

- A payment counts if it succeeded and was captured. Failed and test-mode payments are ignored.
- **Net revenue** is the amount paid, minus refunds, minus money withdrawn for a dispute. A dispute stops counting against the project if it is won.
- Everything is shown in **US dollars**. A payment in another currency is converted at the European Central Bank's reference rate for the day it was made (the last earlier working day for weekends and holidays). That rate is stored with the payment, so the figure does not move when rates change later.
- A payment in a currency the ECB does not publish has no rate. It is left out of the dollar figures and counted as "could not be converted".

## Refresh times

| When | What is read |
|---|---|
| On connecting | The last 30 days |
| Every hour | The last 35 days |
| Once a day | The last 90 days |
| **Re-import** in settings | The last 90 days |

So a payment or refund shows within the hour. The dashboard says when the figures were last refreshed. A refund or dispute on a payment more than 90 days old is not picked up.

If Stripe cannot be reached, the stored figures stay as they are and the next run tries again.

## When the key stops working

If you delete the key at Stripe, or take away its permissions, the next refresh is refused. Hack a Track then stops using the key and the settings page asks for a new one. The figures already stored stay on the dashboard, but after 24 hours without a refresh the project no longer counts on the leaderboard.

Paste a new key in the same section. It must be for the same Stripe account; to switch accounts, disconnect first.

## Disconnecting

**Disconnect Stripe** deletes the stored key and all of the project's verified revenue from Hack a Track. Deleting the project does the same.

Hack a Track cannot delete the key at Stripe. Do that yourself in Stripe under Developers, API keys.

Verified payments are kept as long as events are (13 months by default).

## Running it

Verified revenue is off until `STRIPE_KEY_ENCRYPTION_KEY` is set to 32 random bytes, base64-encoded:

```sh
openssl rand -base64 32
```

Without it the Stripe section, its routes, the refresh jobs and the revenue board are absent, startup logs one line saying so, and reported sales work as before. A value that is not 32 bytes stops startup.

Keep the value somewhere safe. If it changes, every stored key becomes unreadable: each connection shows as needing a new key, and each owner has to paste theirs again.

`STRIPE_ALLOW_TEST_KEYS=true` accepts `rk_test_` keys and test-mode payments, for checking the flow against Stripe's test mode. Startup refuses it when `NODE_ENV` is `production`.

The refresh jobs run inside the service process, one connection after another with a pause between requests, so they assume a single instance.

## Sharing

Verified revenue is part of the project's reports, so it is visible to whoever can see the project: the owner always, and Hack Club admins while the project is shared. The same goes for the [API](api.md) and [MCP](mcp.md). Turning sharing off stops it at the next request.

## Checked against Stripe

Checked on 2026-12-18 with a live key created from the prefilled link:

| Request | Stripe's answer |
|---|---|
| The link itself | Opens the key form with Read on Charges and Disputes already selected |
| List charges, list disputes | `200` |
| Read the account (`/v1/account`) | `403`, code `more_permissions_required`. The key cannot read its own account ID, so one project per account is enforced by payment ID |
| Read something not granted (customers, subscriptions) | `403`, code `more_permissions_required` |
| A charge that does not exist | `404`, code `resource_missing` |
| A key that does not exist | `401` |
| An empty request to create a charge, with a read-only key | `403`, code `more_permissions_required`: the permission is checked before the request itself, which would otherwise be a `400` |

Still to be checked:

- A real payment, refund and dispute passing through a sync. The account used had no payments, so the fields of a real charge have only been seen in Stripe's documentation.
- Stripe's answer to the empty create-charge request from a key that does have write access. It is expected to be a `400` for the missing amount; only the read-only side has been seen.
