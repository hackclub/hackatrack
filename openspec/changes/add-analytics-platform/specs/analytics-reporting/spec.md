# Spec Delta

## Purpose

Turns a project's recorded events into the numbers an owner cares about (audience, traffic sources, pages, retention, engagement) and presents them in a dashboard.

## ADDED Requirements

### Requirement: Project dashboard
The system SHALL provide a dashboard for each project that its owner can open, showing all the reports in this capability for a selectable date range. Anyone else permitted to see the project SHALL see the identical dashboard.

#### Scenario: Owner opens the dashboard
- **WHEN** an owner opens one of their projects
- **THEN** the dashboard shows that project's reports for the default date range

#### Scenario: Change the date range
- **WHEN** a viewer selects a different date range
- **THEN** every report on the dashboard reflects only events in that range

#### Scenario: Project with no data yet
- **WHEN** an owner opens a project that has received no events
- **THEN** the dashboard shows the setup instructions and snippet instead of empty reports

### Requirement: Audience totals
For the selected range the system SHALL report the number of unique visitors, page visits, and sessions, and SHALL show visitors and page visits over time.

#### Scenario: Unique visitors
- **WHEN** one visitor ID records five page visits and another records one in the range
- **THEN** the report shows 2 visitors and 6 page visits

#### Scenario: Over time
- **WHEN** a viewer looks at a 30-day range
- **THEN** the dashboard shows visitors and page visits for each day in the range

### Requirement: Sessions
The system SHALL group a visitor's events into sessions, where a session ends after 30 minutes without an event from that visitor.

#### Scenario: Gap starts a new session
- **WHEN** a visitor records events at 10:00, 10:10, and 11:00
- **THEN** the system counts 2 sessions for that visitor

### Requirement: Breakdowns
For the selected range the system SHALL report visitor counts broken down by page, referrer, UTM source, country, device class, browser, and operating system, each ordered from most to least visitors.

#### Scenario: Top pages
- **WHEN** `/pricing` has more visitors than `/about` in the range
- **THEN** `/pricing` is listed above `/about` with its visitor and page visit counts

#### Scenario: Countries
- **WHEN** visitors in the range came from three countries
- **THEN** the country breakdown lists those three countries with their visitor counts, plus an unknown entry if any event had no country

### Requirement: Custom event counts
For the selected range the system SHALL report each custom event name with how many times it occurred and how many unique visitors triggered it.

#### Scenario: Event totals
- **WHEN** "signup" was recorded 12 times by 10 visitors in the range
- **THEN** the report lists "signup" with 12 occurrences and 10 visitors

### Requirement: Retention
The system SHALL report retention as weekly cohorts: visitors grouped by the week they were first seen, with the share of each cohort that returned in each following week.

#### Scenario: Cohort returns
- **WHEN** 100 visitors were first seen in one week and 25 of them recorded an event the following week
- **THEN** that cohort shows 25% retention for week 1

#### Scenario: Weeks not yet elapsed
- **WHEN** a cohort is too recent for a later week to have happened
- **THEN** that week is shown as not yet available, not as zero

### Requirement: Engagement
For the selected range the system SHALL report average page visits per session, average session length, and the share of sessions with a single page visit.

#### Scenario: Single-page sessions
- **WHEN** 40 of 100 sessions in the range contain exactly one page visit
- **THEN** the report shows a 40% single-page session rate

### Requirement: Reports are identical across channels
A report for a given project and date range SHALL return the same numbers whether it is read through the dashboard or through MCP, and regardless of whether the reader is the owner or an admin.

#### Scenario: Dashboard and MCP agree
- **WHEN** the same project and date range are read through the dashboard and through MCP
- **THEN** the visitor, page visit, and session totals match
