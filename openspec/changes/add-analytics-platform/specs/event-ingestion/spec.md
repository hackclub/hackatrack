# Spec Delta

## Purpose

Receives page visits and custom events from a project's site or app, through a tracking snippet or a plain HTTP call, and records them without keeping personal identifiers such as IP addresses.

## ADDED Requirements

### Requirement: Ingestion endpoint
The system SHALL expose an HTTP endpoint that accepts an event carrying a project write key, an event type (page visit or custom), a visitor ID, and optional details (page path, referrer, event name, properties, timezone). The endpoint SHALL require no credential other than the write key and SHALL be callable from browsers on other origins.

#### Scenario: Valid page visit
- **WHEN** a request sends a page visit with a valid write key and visitor ID
- **THEN** the system accepts it and the visit appears in that project's reports

#### Scenario: Unknown write key
- **WHEN** a request sends an event with a write key that matches no project
- **THEN** the system rejects it and stores nothing

#### Scenario: Malformed or oversized event
- **WHEN** a request body is not a valid event or exceeds the size limit
- **THEN** the system rejects it and stores nothing

### Requirement: One-line web setup
The system SHALL serve a tracking snippet that a project owner adds with a single script tag containing their write key. Once added, it SHALL record a page visit on each page load and on each in-page navigation of a single-page app, with no further code.

#### Scenario: Snippet installed on a multi-page site
- **WHEN** a visitor loads a page that includes the snippet
- **THEN** one page visit is recorded with that page's path and referrer

#### Scenario: Single-page app navigation
- **WHEN** a visitor navigates between routes in a single-page app without a full page load
- **THEN** one page visit is recorded for each route visited

### Requirement: Custom events
The snippet SHALL expose a function for recording a named custom event with optional properties, and the ingestion endpoint SHALL accept the same from any HTTP client.

#### Scenario: Custom event from a page
- **WHEN** page code records a custom event named "signup" with properties
- **THEN** the event is stored with that name and those properties under the project

### Requirement: Visitor identification
The snippet SHALL identify a visitor by a random ID that it generates on first visit and keeps in the browser's localStorage for that origin, reusing it on later visits. Clients that do not use the snippet SHALL supply their own visitor ID. The ID SHALL contain nothing derived from the visitor's identity or device.

#### Scenario: Returning visitor
- **WHEN** a visitor returns to the same site in the same browser days later
- **THEN** their events carry the same visitor ID as before

#### Scenario: Storage unavailable
- **WHEN** localStorage is unavailable in the visitor's browser
- **THEN** the snippet still records the page visit, using an ID that lasts only for that page load

#### Scenario: Native app
- **WHEN** a native app sends events with a visitor ID it generated and stored itself
- **THEN** the events are accepted and attributed to that visitor ID

### Requirement: Location and device are derived, not stored raw
For each accepted event the system SHALL derive a country from the sender's IP address, falling back to the reported timezone when the IP cannot be resolved, and SHALL derive device class, browser, and operating system from the user-agent. The system SHALL NOT store the IP address or the user-agent string.

#### Scenario: Country from IP
- **WHEN** an event arrives from an IP address that resolves to a country
- **THEN** the stored event carries that country and no IP address

#### Scenario: Timezone fallback
- **WHEN** an event's IP cannot be resolved but it reports the timezone "Europe/Madrid"
- **THEN** the stored event carries the country for that timezone

#### Scenario: Nothing resolvable
- **WHEN** neither the IP nor a timezone yields a country
- **THEN** the event is stored with the country marked unknown

### Requirement: Traffic source
The system SHALL record where a visit came from as the referring site's hostname and, when present on the page URL, the UTM source, medium, and campaign. It SHALL NOT store the full referring URL.

#### Scenario: Referred visit
- **WHEN** a visitor arrives from `https://news.example.org/item?id=42`
- **THEN** the stored visit's referrer is `news.example.org`

#### Scenario: Direct visit
- **WHEN** a visitor arrives with no referrer
- **THEN** the stored visit is marked as direct

### Requirement: Automated traffic is excluded
The system SHALL discard events whose user-agent identifies a known crawler or automation tool.

#### Scenario: Crawler request
- **WHEN** an event arrives with a known search-crawler user-agent
- **THEN** nothing is stored and reports are unaffected

### Requirement: Per-IP rate limiting
The system SHALL limit how many events it accepts from a single IP address within a time window and SHALL reject events over the limit with a response that indicates rate limiting. The limit SHALL be configurable and its default SHALL be high enough for many visitors sharing one network address.

#### Scenario: Limit exceeded
- **WHEN** a single IP address sends more events than the limit allows within the window
- **THEN** the excess events are rejected with a rate-limit response and are not stored

#### Scenario: Limit resets
- **WHEN** the window passes after an IP address was limited
- **THEN** events from that address are accepted again

#### Scenario: Other senders unaffected
- **WHEN** one IP address is being rate limited
- **THEN** events from other IP addresses are still accepted

### Requirement: Event retention
The system SHALL delete stored events older than 13 months.

#### Scenario: Old events are removed
- **WHEN** an event is more than 13 months old
- **THEN** it no longer appears in reports or exports
