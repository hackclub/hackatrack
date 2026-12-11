# Leaderboard

Hack a Track has a public leaderboard at `/leaderboard`. Anyone can open it without signing in, and the top of each board is also shown on the home page.

## What it shows

Three boards, each covering the last 30 days:

- **Most page visits**
- **Most visitors**: visitors are counted per project and added up, because a visitor ID only means something within one site.
- **Best engagement**: page visits per session. A member needs at least 20 sessions in the period to qualify.

Each row is a member, not a project. A member's numbers are the totals across every project they own, including projects that are not shared with the Hack Club team.

A row contains a place, a number, and a first name. Nothing else is published:

- Project names are never shown.
- The sites and pages being tracked are never shown.
- Last names, email addresses and Slack IDs are never shown.

## Anonymous mode

A signed-in member can turn on **Anonymous mode** at the bottom of the leaderboard page. Their place and numbers stay on the boards, but their name is replaced with "Anonymous". It takes effect at once and can be turned off again.

Anonymous mode is off by default.

## Freshness

The totals are recomputed at most every five minutes, so a new page visit can take that long to appear. Names and anonymous mode are read fresh on every page load.
