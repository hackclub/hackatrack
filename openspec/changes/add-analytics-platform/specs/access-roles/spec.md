# Spec Delta

## Purpose

Defines the user, admin, and superadmin roles, how admin access is granted and revoked, and which projects each role is allowed to see.

## ADDED Requirements

### Requirement: Three roles
The system SHALL recognise three roles: user, admin, and superadmin. Every signed-in account is a user. Admin and superadmin SHALL be determined by the account's Slack ID.

#### Scenario: Ordinary account
- **WHEN** an account whose Slack ID is neither the superadmin's nor in the admin list signs in
- **THEN** it has the user role only

### Requirement: Superadmin is fixed by configuration
The system SHALL treat exactly one Slack ID, set in deployment configuration, as the superadmin. No action inside the application SHALL grant, change, or remove the superadmin.

#### Scenario: Superadmin signs in
- **WHEN** the account whose Slack ID matches the configured superadmin Slack ID signs in
- **THEN** it has superadmin permissions

#### Scenario: Superadmin cannot be removed in the app
- **WHEN** anyone attempts to remove the superadmin's Slack ID through the admin management screen
- **THEN** the system refuses and the superadmin keeps their role

### Requirement: Superadmin manages admins by Slack ID
The system SHALL let the superadmin, and only the superadmin, add and remove admins by entering a Slack ID. A Slack ID SHALL be addable before its owner has ever signed in.

#### Scenario: Add an admin who has an account
- **WHEN** the superadmin adds the Slack ID of an existing user
- **THEN** that user has admin permissions on their next request

#### Scenario: Add an admin who has never signed in
- **WHEN** the superadmin adds a Slack ID that matches no account, and that person later signs in
- **THEN** they have admin permissions from their first sign-in

#### Scenario: Admin tries to manage admins
- **WHEN** an admin who is not the superadmin tries to open admin management or add or remove an admin
- **THEN** the system refuses

### Requirement: Revocation is immediate
The system SHALL evaluate a requester's role on every request, so that removing an admin takes effect on their next request through any channel, including existing sessions and personal access tokens.

#### Scenario: Removed admin with an open session
- **WHEN** the superadmin removes an admin who is currently signed in
- **THEN** that person's next request to another owner's shared project is refused

#### Scenario: Removed admin with a token
- **WHEN** a removed admin's personal access token requests another owner's shared project
- **THEN** the request is refused

### Requirement: Elevated visibility is limited to shared projects
Admins and the superadmin SHALL be able to view every project that is shared with the Hack Club team, with the same dashboard and reports its owner sees. They SHALL NOT be able to view, list, or learn of the existence of any unshared project they do not own.

#### Scenario: Admin views a shared project
- **WHEN** an admin opens a shared project owned by someone else
- **THEN** the system shows the same dashboard the owner sees

#### Scenario: Admin requests an unshared project
- **WHEN** an admin or the superadmin requests an unshared project owned by someone else
- **THEN** the system responds exactly as it would for a project that does not exist

#### Scenario: Admin project list
- **WHEN** an admin lists all projects
- **THEN** the list contains their own projects and every shared project, and no unshared project owned by others

### Requirement: Elevated access is read-only
Admins and the superadmin SHALL NOT be able to change or delete a project they do not own, nor its keys, settings, or data.

#### Scenario: Admin attempts to change another owner's project
- **WHEN** an admin submits a settings change or deletion for a shared project they do not own
- **THEN** the system refuses and the project is unchanged

### Requirement: Admin changes are recorded
The system SHALL record every addition and removal of an admin with the affected Slack ID, who made the change, and when, and SHALL show that record to the superadmin.

#### Scenario: Grant appears in the record
- **WHEN** the superadmin adds an admin
- **THEN** the admin change record shows the added Slack ID, the superadmin as actor, and the time
