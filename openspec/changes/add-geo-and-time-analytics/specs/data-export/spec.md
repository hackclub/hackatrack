# Spec Delta

## ADDED Requirements

### Requirement: Export includes place and engagement time
Each exported event SHALL include its region and city where known. Engagement events SHALL be included in the export, identified by their type, with their visible seconds.

#### Scenario: Event with a city
- **WHEN** an owner exports a range containing an event recorded from Berlin
- **THEN** that event's row carries its country, region, and city

#### Scenario: Engagement event
- **WHEN** an owner exports a range containing an engagement event of 45 seconds
- **THEN** the export contains a row of the engagement type with 45 in the visible seconds column
