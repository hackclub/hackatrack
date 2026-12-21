# Spec Delta

## ADDED Requirements

### Requirement: Geography and lifespan tools
The MCP endpoint SHALL offer a read-only tool for the geography report and a read-only tool for visitor lifespan, each for one project and date range, and its engagement tool SHALL include time on site. Each SHALL return the same figures the dashboard shows.

#### Scenario: Read geography
- **WHEN** an agent requests the geography report for a project and date range
- **THEN** it receives the same countries, regions, cities, and "Other" entries, with the same counts, that the dashboard shows

#### Scenario: Read lifespan
- **WHEN** an agent requests visitor lifespan for a project and date range
- **THEN** it receives the returning share and the average and median lifespan the dashboard shows

#### Scenario: Engagement includes time on site
- **WHEN** an agent requests engagement for a project and date range
- **THEN** the result includes average and median time on site, the share of sessions measured, and whether the figure is an estimate

### Requirement: Place filter on tools
The MCP tools for audience totals, time series, breakdowns, and engagement SHALL accept an optional place (a country, optionally narrowed to a region or city) and, when given, SHALL return figures for that place only.

#### Scenario: Totals for one country
- **WHEN** an agent requests audience totals with the place set to a country
- **THEN** it receives the totals the dashboard's place overview shows for that country

#### Scenario: Place below the minimum
- **WHEN** an agent requests figures for a region or city with fewer than the minimum number of visitors in the range
- **THEN** the tool returns an error saying there are not enough visitors to report on that place, and no figures

#### Scenario: Unrecognised place
- **WHEN** an agent supplies a place that is not a valid country, region, or city identifier
- **THEN** the tool returns an error describing the accepted form
