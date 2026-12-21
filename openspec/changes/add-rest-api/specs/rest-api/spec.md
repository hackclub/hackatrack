# Spec Delta

## Purpose

Lets programs and scripts read a user's projects and their analytics over plain HTTP with a personal access token, under the same visibility rules as the dashboard.

## ADDED Requirements

### Requirement: Bearer token authentication
Every API endpoint SHALL require a personal access token sent as a Bearer token and SHALL accept no other credential. The caller's identity and role SHALL be taken only from the token, never from the request's path, query, or body.

#### Scenario: Valid token
- **WHEN** a request presents a valid personal access token
- **THEN** the system answers it as the user who owns that token

#### Scenario: Missing, revoked, or wrong kind of credential
- **WHEN** a request presents no token, a revoked token, a project write key, or only a browser session cookie
- **THEN** the system rejects it as unauthenticated and returns no data

### Requirement: Users are addressed by Hack Club Auth ID
The API SHALL identify the account being asked about by its Hack Club Auth ID, the subject identifier issued at sign-in. The dashboard SHALL show each signed-in user their own ID.

#### Scenario: User finds their ID
- **WHEN** a signed-in user opens the tokens page
- **THEN** the page shows their Hack Club Auth ID, ready to copy

### Requirement: List a user's projects
The API SHALL offer an operation that, given a user ID, returns that user's projects the caller is permitted to see: all of them when the caller is that user, only those shared with the Hack Club team when the caller is an admin, and none otherwise. Each project SHALL carry its ID, name, sharing state, creation time, and its visitors, page visits, and sessions for the requested date range.

#### Scenario: Caller lists their own projects
- **WHEN** a user's token requests the projects of that same user
- **THEN** the response lists every project the user owns, shared or not

#### Scenario: Admin lists another user's projects
- **WHEN** an admin's token requests the projects of another user who owns one shared and one unshared project
- **THEN** the response lists only the shared project

#### Scenario: Ordinary user asks about someone else
- **WHEN** a non-admin token requests the projects of another user
- **THEN** the response is an empty list

#### Scenario: Unknown user
- **WHEN** any token requests the projects of a user ID that matches no account
- **THEN** the response is an empty list, identical to that for a user with no visible projects

### Requirement: Get one project
The API SHALL offer an operation that, given a user ID and a project ID, returns that project's details and its reports for a date range, when the project is owned by the named user and the caller is permitted to see it. In every other case it SHALL respond exactly as it would for a project that does not exist.

#### Scenario: Owner reads their project
- **WHEN** a user's token requests one of that user's projects under their own user ID
- **THEN** the response contains the project's details and reports

#### Scenario: Admin reads a shared project
- **WHEN** an admin's token requests another user's shared project under that user's ID
- **THEN** the response contains the project's details and reports

#### Scenario: Admin requests an unshared project
- **WHEN** an admin's token requests another user's unshared project
- **THEN** the response is not-found

#### Scenario: Project does not belong to the named user
- **WHEN** a token requests a project it is permitted to see, but under the user ID of someone who does not own it
- **THEN** the response is not-found

#### Scenario: Ordinary user requests another user's project
- **WHEN** a non-admin token requests a project owned by someone else
- **THEN** the response is not-found

### Requirement: Reports match the dashboard
The reports returned for a project and date range SHALL contain the same figures the dashboard shows for that project and range.

#### Scenario: API and dashboard agree
- **WHEN** the same project and date range are read through the API and through the dashboard
- **THEN** the visitor, page visit, and session totals match

### Requirement: Date range and report selection
Both operations SHALL accept an optional first and last day, defaulting to the last 30 days. The single-project operation SHALL also accept an optional list of report names to return, defaulting to all. Invalid input SHALL produce an error that says what was wrong and what is accepted.

#### Scenario: Default range
- **WHEN** a request gives no dates
- **THEN** the response covers the last 30 days and states the range it used

#### Scenario: Selected reports
- **WHEN** a request asks for only the audience totals and time series
- **THEN** the response contains those two reports and no others

#### Scenario: Unknown report name
- **WHEN** a request asks for a report name that does not exist
- **THEN** the system rejects it with an error listing the accepted names

#### Scenario: Range outside retention
- **WHEN** a request's first day is earlier than the oldest data kept
- **THEN** the system rejects it with an error stating the earliest accepted date

### Requirement: Read-only and free of secrets
The API SHALL offer no operation that creates, changes, or deletes anything. Its responses SHALL NOT contain project write keys, email addresses, Slack IDs, or access tokens.

#### Scenario: Project response content
- **WHEN** any project is returned by the API
- **THEN** the response contains no write key, email address, or Slack ID

#### Scenario: Write attempt
- **WHEN** a request uses a method that would change data on any API path
- **THEN** the system rejects it and changes nothing

### Requirement: Access is evaluated on every request
The API SHALL evaluate the caller's role and each project's sharing state at the time of each request.

#### Scenario: Admin is removed
- **WHEN** a removed admin's token requests another user's shared project
- **THEN** the response is not-found

#### Scenario: Owner stops sharing
- **WHEN** an owner turns sharing off and an admin's token then requests that project
- **THEN** the response is not-found

### Requirement: Per-token rate limiting
The API SHALL limit how many requests it accepts from one token within a time window and SHALL reject requests over the limit with a response that indicates rate limiting and when to retry.

#### Scenario: Limit exceeded
- **WHEN** one token sends more requests than the limit allows within the window
- **THEN** the excess requests are rejected with a rate-limit response and a retry time

#### Scenario: Other tokens unaffected
- **WHEN** one token is being rate limited
- **THEN** requests from other tokens are still answered

### Requirement: Published documentation
The system SHALL publish, without sign-in, a documentation page and a machine-readable description of the API covering every operation, its parameters, its response fields, its errors, the access rules, and a working example request.

#### Scenario: Reading the docs
- **WHEN** someone who is not signed in opens the API documentation
- **THEN** it shows both operations, how to authenticate, who can read what, and an example request and response

#### Scenario: Description matches behavior
- **WHEN** a response from each operation is checked against the machine-readable description
- **THEN** the response conforms to it
