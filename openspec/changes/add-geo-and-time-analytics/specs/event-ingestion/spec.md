# Spec Delta

## ADDED Requirements

### Requirement: Region and city are derived, not stored raw
For each accepted event whose sender IP address resolves, the system SHALL derive a region (state or province) and a city in addition to the country. The system SHALL NOT store the IP address, and SHALL NOT store a location more precise than the city.

#### Scenario: IP resolves to a city
- **WHEN** an event arrives from an IP address that resolves to San Francisco, California, United States
- **THEN** the stored event carries that country, region and city, and no IP address

#### Scenario: IP resolves to a country only
- **WHEN** an event arrives from an IP address that resolves to a country but no region or city
- **THEN** the stored event carries the country, with region and city marked unknown

#### Scenario: Timezone fallback
- **WHEN** an event's IP cannot be resolved but it reports the timezone "Europe/Madrid"
- **THEN** the stored event carries the country for that timezone, with region and city marked unknown

### Requirement: Engagement time events
The ingestion endpoint SHALL accept an engagement event carrying a project write key, a visitor ID, and the number of seconds a page was visible to the visitor. The system SHALL count at most 30 minutes from a single engagement event. An engagement event SHALL NOT be recorded as a page visit or as a custom event.

#### Scenario: Valid engagement event
- **WHEN** a request sends an engagement event of 45 seconds with a valid write key and visitor ID
- **THEN** the system accepts it and records 45 seconds of visible time for that visitor

#### Scenario: Time over the cap
- **WHEN** a request sends an engagement event of 3 hours
- **THEN** the system accepts it and records 30 minutes

#### Scenario: Zero or negative time
- **WHEN** a request sends an engagement event of zero or negative seconds
- **THEN** the system rejects it and stores nothing

### Requirement: Snippet reports visible time
The tracking snippet SHALL measure how long each page is visible in the foreground and SHALL send that time as an engagement event when the page is hidden, closed, or replaced by an in-page navigation. This SHALL need no code from the project owner beyond the existing script tag.

#### Scenario: Visitor reads a page and closes the tab
- **WHEN** a visitor keeps a page in the foreground for 40 seconds and then closes the tab
- **THEN** about 40 seconds of visible time is recorded for that visitor

#### Scenario: Time in a background tab is not counted
- **WHEN** a visitor views a page for 10 seconds, switches to another tab for 5 minutes, then returns for 20 seconds and leaves
- **THEN** about 30 seconds of visible time is recorded in total

#### Scenario: Single-page app navigation
- **WHEN** a visitor spends 15 seconds on one route of a single-page app and then navigates to another route
- **THEN** about 15 seconds is recorded for the first route before the second route's page visit
