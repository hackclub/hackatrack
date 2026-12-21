# Spec Delta

## ADDED Requirements

### Requirement: Revenue board
The public leaderboard SHALL include a board ranking members by net verified revenue over the last 30 days, totalled across every project the member owns and shown in whole US dollars. Reported sales SHALL NOT count toward it.

#### Scenario: Member with two connected projects
- **WHEN** a listed member's two projects have 300 and 200 US dollars of net verified revenue in the last 30 days
- **THEN** the board shows that member with 500 US dollars

#### Scenario: Reported sales only
- **WHEN** a member has reported sales but no verified revenue
- **THEN** the member does not appear on the revenue board

#### Scenario: Refund lowers the figure
- **WHEN** one of a listed member's payments in the period is refunded
- **THEN** the member's figure on the board drops by the refunded amount

### Requirement: Revenue board uses fresh figures only
A project SHALL count toward the revenue board only while its verified revenue has been refreshed from Stripe within the last 24 hours.

#### Scenario: Key deleted at Stripe
- **WHEN** a listed member's only connected project has not been refreshed for more than 24 hours
- **THEN** the member no longer appears on the revenue board

#### Scenario: Key replaced
- **WHEN** that member supplies a working key and the project is refreshed
- **THEN** the member appears on the board again with the refreshed figure

### Requirement: Revenue board is opt-in
A member SHALL appear on the revenue board only while they have turned on showing their revenue, which SHALL be off by default. Anonymous mode SHALL apply to the revenue board as it does to the others.

#### Scenario: Default
- **WHEN** a member connects Stripe and changes no setting
- **THEN** the member does not appear on the revenue board

#### Scenario: Member opts in
- **WHEN** a member with verified revenue turns on showing their revenue
- **THEN** they appear on the revenue board with a place, a dollar figure, and their first name

#### Scenario: Member opts out again
- **WHEN** a listed member turns showing their revenue off
- **THEN** they no longer appear on the revenue board

#### Scenario: Anonymous member
- **WHEN** a member with anonymous mode on has opted in to the revenue board
- **THEN** their row shows "Anonymous" with the same place and figure

### Requirement: Revenue board reveals nothing beyond the figure
The revenue board SHALL show no project name, product, customer, Stripe account identifier, or individual payment.

#### Scenario: Public page content
- **WHEN** the revenue board is rendered
- **THEN** each row contains only a place, a dollar figure, and a first name or "Anonymous"
