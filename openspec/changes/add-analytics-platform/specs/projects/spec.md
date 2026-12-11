# Spec Delta

## Purpose

Lets a user create and manage analytics projects, each of which is a fully separate container for one site or app's data, and decide whether a project is shared with the Hack Club team.

## ADDED Requirements

### Requirement: Create a project
The system SHALL let a signed-in user create a project by giving it a name. A user SHALL NOT have two projects with the same name. On creation the system SHALL issue the project a write key and show setup instructions containing a ready-to-paste tracking snippet.

#### Scenario: Successful creation
- **WHEN** a user creates a project named "my-site"
- **THEN** the project exists, is owned by that user, and the user is shown a snippet containing the project's write key

#### Scenario: Duplicate name
- **WHEN** a user creates a project with a name they already use
- **THEN** the system refuses and explains that the name is taken

### Requirement: Sharing option on creation
The project creation form SHALL offer a "Share with the Hack Club team" option that is on by default and can be turned off. Next to it the form SHALL state that sharing is mandatory when the metrics are used for a YSWS program. The system SHALL NOT enforce that rule.

#### Scenario: Default is shared
- **WHEN** a user creates a project without touching the sharing option
- **THEN** the project is shared with the Hack Club team

#### Scenario: User opts out
- **WHEN** a user turns the sharing option off and creates the project
- **THEN** the project is created unshared

#### Scenario: Notice is visible
- **WHEN** a user opens the project creation form
- **THEN** the form shows the notice that sharing is mandatory for YSWS program metrics

### Requirement: Owner can change sharing later
The system SHALL let a project's owner turn sharing on or off at any time, showing the same YSWS notice, and the change SHALL take effect immediately.

#### Scenario: Owner turns sharing off
- **WHEN** an owner turns sharing off for a shared project
- **THEN** admins can no longer see the project on their next request

### Requirement: Project isolation
Every event, key, and report SHALL belong to exactly one project. A request SHALL only ever read data from a project the requester is allowed to see, and a write key SHALL only ever add data to its own project.

#### Scenario: Another user's project
- **WHEN** a user requests a project owned by someone else
- **THEN** the system responds exactly as it would for a project that does not exist

#### Scenario: Reports never mix projects
- **WHEN** a user with two projects views a report for one of them
- **THEN** the report contains no data from the other project

### Requirement: Write keys
Each project SHALL have a write key that is safe to publish in page source: it SHALL permit adding events to that project and nothing else. The owner SHALL be able to rotate it, after which the old key is rejected.

#### Scenario: Write key cannot read
- **WHEN** a request presents a write key to any reporting, export, or MCP endpoint
- **THEN** the system rejects it as unauthenticated

#### Scenario: Rotate key
- **WHEN** an owner rotates a project's write key
- **THEN** events sent with the old key are rejected and events sent with the new key are accepted

### Requirement: Allowed origins
The system SHALL let an owner list the web origins allowed to send events for a project. When the list is non-empty, events from a browser on any other origin SHALL be rejected. When the list is empty, events SHALL be accepted from any origin.

#### Scenario: Origin not on the list
- **WHEN** a project allows only `https://example.com` and a browser on `https://other.test` sends an event
- **THEN** the event is rejected

#### Scenario: Empty list
- **WHEN** a project has no allowed origins configured
- **THEN** events are accepted regardless of origin

### Requirement: Rename and delete
The system SHALL let an owner rename a project and delete it. Deleting a project SHALL permanently remove its events and keys, and SHALL require the owner to confirm by typing the project name.

#### Scenario: Delete a project
- **WHEN** an owner confirms deletion by typing the project name
- **THEN** the project, its events, and its write key no longer exist, and events sent with that key are rejected

#### Scenario: Wrong confirmation
- **WHEN** an owner submits deletion with text that does not match the project name
- **THEN** nothing is deleted
