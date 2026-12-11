# Roles and admins

| | See own projects | See projects shared with Hack Club | Change a project | Add or remove admins |
|---|---|---|---|---|
| User | yes | no | own only | no |
| Admin | yes | yes | own only | no |
| Superadmin | yes | yes | own only | yes |

Roles come from the Slack ID on a person's Hack Club account.

## What admins can and cannot do

Admins open any shared project and see exactly the dashboard its owner sees, including CSV export and MCP access. They reach them through Shared projects in the navigation.

They cannot change, rotate keys for, or delete a project they do not own. They cannot see unshared projects at all: a request for one gets the same "not found" as a project that does not exist. This applies to the superadmin too.

When an owner turns sharing off, the project disappears for admins on their next request.

## The superadmin

There is exactly one, set by the `SUPERADMIN_SLACK_ID` environment variable. Nothing in the app can grant, change, or remove it; changing it means changing the variable and restarting the service.

To find a Slack ID: open the person's Slack profile, click the three dots, and choose Copy member ID. It looks like `U0123ABCD`.

## Adding an admin

1. Sign in as the superadmin.
2. Open Admins in the navigation.
3. Enter the person's Slack ID and click Add admin.

They have admin access on their next page load. If they have never signed in, they get it on their first sign-in; until then the list shows "Has not signed in yet".

Someone whose Hack Club account has no linked Slack ID cannot be made an admin.

## Removing an admin

Click Remove next to their entry on the Admins page. It takes effect on their very next request, including for sessions that are already open and for personal access tokens they created. Roles are looked up on every request and never stored in a session or token.

## Change record

The Admins page lists every addition and removal with the Slack ID, who made the change, and when. The record is append-only.
