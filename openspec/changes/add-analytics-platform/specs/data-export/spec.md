# Spec Delta

## Purpose

Lets a project owner take their analytics data out of the platform as a file they can open elsewhere.

## ADDED Requirements

### Requirement: Export raw events as CSV
The system SHALL let anyone permitted to see a project download its raw events for a chosen date range as a CSV file with a header row and one row per event, containing every stored field of each event.

#### Scenario: Export a date range
- **WHEN** an owner exports a project for a date range
- **THEN** the system returns a CSV file containing exactly the events in that range, each with its time, type, name, path, referrer, UTM fields, country, device, browser, operating system, visitor ID, and properties

#### Scenario: Empty range
- **WHEN** the chosen range contains no events
- **THEN** the system returns a CSV file with only the header row

#### Scenario: Values containing commas or quotes
- **WHEN** an event field contains a comma, quote, or line break
- **THEN** the field is quoted so that the file parses back to the original values

### Requirement: Export handles large projects
The system SHALL deliver an export of any size within the retention window without failing or exhausting the service's memory.

#### Scenario: Large export
- **WHEN** an owner exports a range containing several million events
- **THEN** the download completes and contains every event in the range

### Requirement: Export is available to scripts
The system SHALL accept a personal access token as well as a browser session for export, so that an owner can download exports from a script.

#### Scenario: Export with a token
- **WHEN** a request presents a valid personal access token and asks to export a project its owner may see
- **THEN** the system returns the CSV file

### Requirement: Export respects project visibility
Export SHALL follow the same visibility rules as the dashboard.

#### Scenario: Project the requester cannot see
- **WHEN** a requester asks to export a project they are not permitted to see
- **THEN** the system responds exactly as it would for a project that does not exist
