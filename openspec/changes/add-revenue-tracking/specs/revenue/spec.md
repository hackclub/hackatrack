# Spec Delta

## Purpose

Lets a project owner see what their project earns next to its traffic, from sales they report themselves and from revenue verified by a connected Stripe account, and keeps the two clearly apart.

## ADDED Requirements

### Requirement: Report a sale
The ingestion endpoint SHALL accept a sale carrying a project write key, an amount in the currency's smallest unit, and a three-letter currency code, with an optional sale ID and visitor ID. A sale ID SHALL be counted once per project however many times it is sent.

#### Scenario: Valid sale
- **WHEN** a request sends a sale of 1999 in USD with a valid write key
- **THEN** the system accepts it and the sale appears in that project's reported sales

#### Scenario: Invalid amount or currency
- **WHEN** a request sends a sale with a zero, negative, or fractional amount, or an unrecognised currency code
- **THEN** the system rejects it and stores nothing

#### Scenario: Same sale sent twice
- **WHEN** two requests send a sale with the same sale ID for the same project
- **THEN** the sale is counted once

### Requirement: Reported sales on the dashboard
For the selected range the dashboard SHALL show reported sales as a count and a total per currency, and per day, labelled as self-reported and not verified. Amounts in different currencies SHALL NOT be added together.

#### Scenario: Sales in two currencies
- **WHEN** a project has reported sales of 50.00 USD and 30.00 EUR in the range
- **THEN** the dashboard shows the two totals separately

#### Scenario: Label
- **WHEN** reported sales are shown
- **THEN** they are labelled as reported by the project and not verified

### Requirement: Connect Stripe
The system SHALL let a project's owner, and no one else, connect a Stripe account to the project by supplying a restricted, live-mode Stripe API key created in that account. The project SHALL be connected only after the system has read payments from Stripe with the key. The system SHALL refuse a full secret key without using it.

#### Scenario: Owner connects
- **WHEN** an owner submits a restricted live key that can read payments
- **THEN** the project shows as connected

#### Scenario: Full secret key
- **WHEN** an owner submits a key that is not a restricted key
- **THEN** the system refuses it, makes no request to Stripe with it, stores nothing, and tells the owner to delete that key at Stripe

#### Scenario: Key cannot read payments
- **WHEN** an owner submits a restricted key that Stripe rejects or that is not permitted to read payments
- **THEN** the system refuses it and the project remains unconnected

#### Scenario: Test-mode key
- **WHEN** an owner submits a test-mode key
- **THEN** the system refuses it and the project remains unconnected

#### Scenario: Admin cannot connect
- **WHEN** an admin tries to connect or disconnect Stripe on a shared project they do not own
- **THEN** the system refuses and the project is unchanged

### Requirement: Stored keys are protected
The system SHALL store a project's Stripe key only in encrypted form, SHALL never display it again after it is saved beyond its last four characters, and SHALL never write it to a log or include it in any response, report, or export.

#### Scenario: Key at rest
- **WHEN** a key has been saved
- **THEN** the stored value is not the key and cannot be turned back into it without a secret held outside the database

#### Scenario: Settings page after saving
- **WHEN** an owner opens the settings of a connected project
- **THEN** the page shows only the last four characters of the key

#### Scenario: A request to Stripe fails
- **WHEN** a request made with a stored key fails
- **THEN** no log line and no message shown to anyone contains the key

### Requirement: One Stripe account per project
A Stripe account SHALL be connected to at most one project across the whole system, and a project to at most one Stripe account. No payment SHALL count toward more than one project.

#### Scenario: Account already connected elsewhere
- **WHEN** an owner tries to connect a Stripe account that is already connected to another project, their own or anyone else's
- **THEN** the system refuses and explains that the account is already connected

#### Scenario: Replacement key for a different account
- **WHEN** an owner of a connected project submits a key belonging to a different Stripe account
- **THEN** the system refuses it and the existing connection is unchanged

### Requirement: Verified revenue comes only from Stripe
The system SHALL record verified revenue only from payments it has itself read from Stripe using the project's key. It SHALL record only successful live-mode payments.

#### Scenario: Payment on a connected account
- **WHEN** a connected account takes a successful live payment
- **THEN** the payment is recorded for that account's project at the next refresh

#### Scenario: Test-mode or failed payment
- **WHEN** Stripe returns a test-mode payment or a payment that did not succeed
- **THEN** nothing is recorded for it

#### Scenario: Payment read twice
- **WHEN** the same payment is read from Stripe in two refreshes
- **THEN** it is counted once

### Requirement: Verified revenue is refreshed
The system SHALL re-read every connected account's recent payments from Stripe at least once an hour, SHALL let the owner trigger a refresh, and SHALL show when a project's verified revenue was last refreshed.

#### Scenario: Hourly refresh
- **WHEN** a payment made in the last 30 days is refunded at Stripe
- **THEN** the project's net revenue reflects the refund within an hour

#### Scenario: Stripe temporarily unavailable
- **WHEN** a refresh fails because Stripe cannot be reached
- **THEN** stored figures are unchanged and the next refresh tries again

#### Scenario: Key stops working
- **WHEN** Stripe rejects a stored key
- **THEN** the system stops using it, keeps the figures already recorded, and tells the owner the key needs replacing

### Requirement: Revenue is net of refunds and disputes
Verified revenue for a payment SHALL be its amount minus any amount refunded and minus any amount withdrawn for a dispute that has not been reinstated.

#### Scenario: Partial refund
- **WHEN** a 100.00 payment is later refunded by 40.00
- **THEN** it contributes 60.00 to net revenue

#### Scenario: Dispute lost
- **WHEN** a payment's full amount is withdrawn for a dispute
- **THEN** it contributes nothing to net revenue

### Requirement: Minimal Stripe data
From Stripe the system SHALL store only the project's key, the connected account's identifier where the key allows reading it, and, for each payment, its identifier, amount, refunded amount, disputed amount, currency, and time. It SHALL NOT store customer names, email addresses, payment method details, or descriptions.

#### Scenario: Payment with customer details
- **WHEN** a payment read from Stripe included the customer's name, email, and card details
- **THEN** none of those appear anywhere in stored data or logs

### Requirement: Recent history on connection
When a Stripe account is connected the system SHALL read that account's successful live payments from the previous 30 days and record them as verified revenue.

#### Scenario: Account with earlier payments
- **WHEN** an owner connects an account that took three live payments in the previous 30 days
- **THEN** those three payments appear in the project's verified revenue

### Requirement: Verified revenue in US dollars
Verified revenue SHALL be shown in US dollars. A payment in another currency SHALL be converted at the exchange rate for the day it was made, and the converted amount SHALL NOT change when rates change later. A payment whose currency cannot be converted SHALL be left out of dollar totals and counted separately.

#### Scenario: Euro payment
- **WHEN** a 100.00 EUR payment is made on a day when one euro is worth 1.10 US dollars
- **THEN** it contributes 110.00 US dollars, on that day and every later day

#### Scenario: Unsupported currency
- **WHEN** a payment is in a currency for which no rate is available
- **THEN** it is excluded from dollar totals and the dashboard shows how many payments could not be converted

### Requirement: Verified revenue on the dashboard
For the selected range the dashboard of a connected project SHALL show net revenue, gross revenue, refunded amount, and number of payments, and net revenue per day, labelled as verified by Stripe, with the time of the last refresh. Anyone permitted to see the project SHALL see the same figures.

#### Scenario: Owner views revenue
- **WHEN** an owner opens a connected project
- **THEN** the dashboard shows its verified revenue for the selected range

#### Scenario: Admin views a shared project
- **WHEN** an admin opens a shared, connected project owned by someone else
- **THEN** the admin sees the same verified revenue the owner sees

#### Scenario: Project not connected
- **WHEN** a project has no Stripe account connected
- **THEN** its owner sees an invitation to connect one, and other viewers see that no verified revenue is available

### Requirement: Disconnect Stripe
The system SHALL let the owner disconnect Stripe. Disconnecting, or deleting the project, SHALL delete the stored key and that project's verified revenue, and SHALL tell the owner that the key itself can only be deleted at Stripe.

#### Scenario: Owner disconnects
- **WHEN** an owner disconnects Stripe from a project
- **THEN** the project shows as unconnected, its verified revenue and stored key are gone, and the account is no longer read

#### Scenario: Project deleted
- **WHEN** an owner deletes a connected project
- **THEN** the stored key, verified revenue, and reported sales for it no longer exist

### Requirement: Revenue through other channels
Verified revenue and reported sales for a project and date range SHALL be readable through MCP, and through the REST API where one exists, under the same visibility rules and with the same figures as the dashboard.

#### Scenario: Agent reads revenue
- **WHEN** an agent requests revenue for a project its token's user can see
- **THEN** it receives the same verified and reported figures the dashboard shows

#### Scenario: Project the user cannot see
- **WHEN** an agent requests revenue for a project its token's user is not permitted to see
- **THEN** it receives a not-found error and no data

### Requirement: Revenue data retention
The system SHALL delete reported sales and verified payments older than 13 months.

#### Scenario: Old payment
- **WHEN** a verified payment or reported sale is more than 13 months old
- **THEN** it no longer appears in any report
