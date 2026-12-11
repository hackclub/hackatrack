# Spec Delta

## Purpose

Lets people sign in to the analytics platform with their Hack Club account and lets their tools act on their behalf through personal access tokens.

## ADDED Requirements

### Requirement: Sign in with Hack Club OAuth
The system SHALL authenticate users only through Hack Club OAuth. There SHALL be no separate sign-up step and no password: a person's first successful sign-in creates their account.

#### Scenario: First sign-in creates an account
- **WHEN** a person with no account completes the Hack Club OAuth flow
- **THEN** the system creates an account for them and signs them in

#### Scenario: Returning sign-in reuses the account
- **WHEN** a person who already has an account completes the Hack Club OAuth flow
- **THEN** the system signs them in to the same account with all their projects intact

#### Scenario: OAuth flow is cancelled or fails
- **WHEN** the OAuth flow returns an error or an invalid state value
- **THEN** the system does not sign the person in and shows a sign-in error

### Requirement: Stored account data
The system SHALL identify an account by the OAuth subject identifier and SHALL store only the subject identifier, email, name, and Slack ID from the identity provider. Email, name, and Slack ID SHALL be refreshed on every sign-in.

#### Scenario: Email changes at the identity provider
- **WHEN** a user whose email changed at Hack Club signs in again
- **THEN** the system updates the stored email and keeps the same account and projects

#### Scenario: Account without a Slack ID
- **WHEN** a person whose Hack Club account has no Slack ID signs in
- **THEN** the system signs them in as a regular user with no Slack ID stored

### Requirement: Browser sessions
The system SHALL keep a signed-in browser session that is not readable by page scripts, and SHALL let the user sign out, which ends that session immediately.

#### Scenario: Unauthenticated dashboard request
- **WHEN** a request without a valid session asks for a dashboard page
- **THEN** the system redirects it to sign-in

#### Scenario: Sign out
- **WHEN** a signed-in user signs out
- **THEN** later requests carrying the old session are treated as unauthenticated

### Requirement: Personal access tokens
The system SHALL let a signed-in user create named personal access tokens, list them, and revoke them. A token's value SHALL be shown exactly once, at creation, and SHALL NOT be recoverable afterwards. A token SHALL carry the same read access as the user who owns it.

#### Scenario: Create a token
- **WHEN** a user creates a token named "laptop"
- **THEN** the system displays the token value once and lists "laptop" among the user's tokens without its value

#### Scenario: Revoke a token
- **WHEN** a user revokes a token
- **THEN** any later request presenting that token is rejected as unauthenticated

#### Scenario: Token shows last use
- **WHEN** a token is used to make a request
- **THEN** the token list shows when it was last used
