# Spec Delta

## Purpose

Lets a user connect their AI agent tools to the platform over MCP so the agent can read the user's analytics on their behalf.

## ADDED Requirements

### Requirement: MCP endpoint
The system SHALL expose a remote MCP endpoint over HTTP that standard MCP clients can connect to using only the endpoint URL and a personal access token.

#### Scenario: Client connects with a token
- **WHEN** an MCP client connects with a valid personal access token
- **THEN** the connection succeeds and the client can list the available tools

#### Scenario: Missing or invalid token
- **WHEN** an MCP client connects with no token, a revoked token, or a write key
- **THEN** the system rejects the connection as unauthenticated

### Requirement: Read-only analytics tools
The MCP endpoint SHALL offer tools to list the projects the token's user can see and, for one project and date range, to read audience totals, a time series, a breakdown by a chosen dimension, custom event counts, retention cohorts, and engagement. It SHALL offer no tool that changes or deletes anything.

#### Scenario: List projects
- **WHEN** an agent calls the project listing tool
- **THEN** it receives the projects the token's user can see, each with its name and whether it is shared

#### Scenario: Read a report
- **WHEN** an agent requests a breakdown by country for a project and date range
- **THEN** it receives the same countries and visitor counts the dashboard shows for that project and range

#### Scenario: No write tools
- **WHEN** an agent lists the available tools
- **THEN** none of them creates, modifies, or deletes projects, keys, tokens, or events

### Requirement: MCP respects project visibility
Every MCP tool SHALL apply the same visibility rules as the dashboard, evaluated for the token's user at the time of the call.

#### Scenario: Project the user cannot see
- **WHEN** an agent requests a report for a project the token's user is not permitted to see
- **THEN** the tool returns a not-found error and no data

#### Scenario: Admin token
- **WHEN** an agent uses an admin's token
- **THEN** it can read the admin's own projects and every shared project, and no unshared project owned by others

### Requirement: Easy client setup
The dashboard SHALL show, next to a user's tokens, the MCP endpoint URL and ready-to-copy connection instructions for common agent tools.

#### Scenario: Copy setup instructions
- **WHEN** a user opens the tokens page
- **THEN** it shows the MCP endpoint URL and connection instructions the user can paste into their agent tool

### Requirement: Clear tool errors
When a tool call has invalid input, such as an unknown dimension or a date range outside the retention window, the tool SHALL return an error that says what was wrong and what values are accepted.

#### Scenario: Unknown dimension
- **WHEN** an agent requests a breakdown by a dimension that does not exist
- **THEN** the tool returns an error listing the accepted dimensions
