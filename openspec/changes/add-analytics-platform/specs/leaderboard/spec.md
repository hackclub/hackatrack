# Spec Delta

## Purpose

Lets anyone see which members' projects are getting the most use, without revealing what those projects are.

## ADDED Requirements

### Requirement: Public leaderboard
The system SHALL publish, without sign-in, boards ranking members by page visits, visitors, and page visits per session, each computed over the last 30 days from the totals across every project the member owns.

#### Scenario: Visitor opens the leaderboard
- **WHEN** someone who is not signed in opens the leaderboard
- **THEN** the system shows each board with a place, a number, and a name for each listed member

#### Scenario: Engagement needs enough sessions
- **WHEN** a member has fewer than 20 sessions in the period
- **THEN** the system leaves that member off the engagement board

#### Scenario: Signed-in member outside the top
- **WHEN** a signed-in member opens the leaderboard and is not among the listed rows of a board they qualify for
- **THEN** the system shows that member their own place and number on that board

### Requirement: Leaderboard reveals no project details
The system SHALL NOT include project names, tracked sites or pages, email addresses, Slack IDs, or last names anywhere in the leaderboard.

#### Scenario: Public page content
- **WHEN** the leaderboard or the home page preview is rendered
- **THEN** the only member detail shown is a first name, and no project name, site, or path appears

### Requirement: Anonymous mode
The system SHALL let a signed-in member turn anonymous mode on or off, off by default, and while it is on SHALL show that member's place and numbers with the name replaced by "Anonymous".

#### Scenario: Member turns anonymous mode on
- **WHEN** a member turns anonymous mode on
- **THEN** from the next page load their rows show "Anonymous" to everyone, with the same place and number

#### Scenario: Anonymous member views the leaderboard
- **WHEN** an anonymous member opens the leaderboard while signed in
- **THEN** the system marks their own row as theirs without showing their name
