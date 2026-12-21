# Spec Delta

## ADDED Requirements

### Requirement: Geography report
For the selected range the system SHALL report visitors and page visits by country, with each country's regions listed beneath it and each region's cities beneath that, every level ordered from most to least visitors.

#### Scenario: Country with regions and cities
- **WHEN** visitors in the range came from San Francisco and Los Angeles in California, and from Berlin
- **THEN** the report lists United States with California beneath it and both cities beneath California, and Germany with Berlin beneath it, each with visitor and page visit counts

#### Scenario: Events stored without a region or city
- **WHEN** some of a country's events have no region or city
- **THEN** their visitors are counted in the country's total and listed beneath it as unknown

### Requirement: Small places are grouped
The geography report SHALL NOT name a region or city that has fewer than a minimum number of visitors in the selected range, five by default. Visitors from such places SHALL be combined into a single "Other" entry beneath the parent country or region. Countries SHALL always be named.

#### Scenario: City below the minimum
- **WHEN** a city has 3 visitors in the range
- **THEN** the city is not named anywhere in the report and its visitors are counted under "Other" for its region

#### Scenario: City reaches the minimum
- **WHEN** a city has 5 visitors in the range
- **THEN** the city is listed by name with its counts

### Requirement: World map
The dashboard SHALL show a world map that shades each country by its number of visitors and marks each named city. Pointing at or focusing a country or city SHALL show its name, visitors, and page visits. The map SHALL show no place the geography table does not name.

#### Scenario: Pointing at a country
- **WHEN** a viewer points at a country that has visitors in the range
- **THEN** the map shows that country's name, visitors, and page visits

#### Scenario: Country with no visitors
- **WHEN** a country has no visitors in the range
- **THEN** it is drawn unshaded and cannot be selected

#### Scenario: Map without scripts
- **WHEN** a viewer's browser does not run page scripts
- **THEN** the map is still shown, and each country and city can still be selected

### Requirement: Place overview
Selecting a country, region, or city on the map or in the geography table SHALL open an overview of that place for the same date range: audience totals, visitors and page visits over time, top pages, referrers, devices, browsers, operating systems, and engagement, each computed only from that place's events.

#### Scenario: Open a country
- **WHEN** a viewer selects Germany
- **THEN** the overview shows totals and breakdowns counting only events from Germany in the selected range

#### Scenario: Place below the minimum
- **WHEN** a viewer requests the overview of a region or city with fewer than the minimum number of visitors in the range
- **THEN** the system shows that there are not enough visitors to report on that place, and no figures

#### Scenario: Place overview follows project visibility
- **WHEN** someone requests a place overview for a project they are not permitted to see
- **THEN** the system responds exactly as it would for a project that does not exist

### Requirement: Time on site
For the selected range the system SHALL report the average and the median time on site per session, computed from the visible time recorded for each session, together with the share of sessions that have recorded visible time.

#### Scenario: Average of measured sessions
- **WHEN** the range has two sessions with 60 and 120 seconds of visible time
- **THEN** the report shows an average time on site of 90 seconds

#### Scenario: Sessions without measurement
- **WHEN** 80 of 100 sessions in the range have recorded visible time
- **THEN** the average and median are computed from those 80 sessions, and the report shows that 80% of sessions were measured

#### Scenario: No measured sessions
- **WHEN** no session in the range has recorded visible time
- **THEN** the report shows the time between each session's first and last event instead, labelled as an estimate

### Requirement: Engagement events do not change other reports
Engagement events SHALL NOT count as page visits or custom events, SHALL NOT start a session, and SHALL NOT make a visitor count as present on a day, in a place, or on a leaderboard where they have no other event.

#### Scenario: Tab closed long after the last page visit
- **WHEN** a visitor loads one page at 10:00 and closes the tab at 13:00, sending an engagement event then
- **THEN** the visitor has one session and one page visit

#### Scenario: Existing totals are unaffected
- **WHEN** engagement events are added to a project's stored events
- **THEN** its visitor, page visit, session, breakdown, custom event, and retention figures are unchanged

### Requirement: Visitor lifespan
For visitors with an event in the selected range, the system SHALL report the share who visited on more than one day, and the average and median number of days between first and last visit among those who did. First and last visit SHALL be taken from all retained events, not only those in the range.

#### Scenario: Returning visitor
- **WHEN** a visitor was first seen on 1 March and last seen on 11 March
- **THEN** that visitor's lifespan is 10 days

#### Scenario: One-day visitors
- **WHEN** 70 of 100 visitors in the range were seen on a single day only
- **THEN** the report shows that 30% of visitors returned, and the average is computed from those 30 visitors

#### Scenario: Limits are explained
- **WHEN** the dashboard shows visitor lifespan
- **THEN** it states that recent visitors have had less time to return and that a visitor who clears their browser storage is counted as new
