# The layout of the settings

What the settings look like and why. The navigation is described in [navigation.md](navigation.md#the-settings), the rules for code in the [conventions](../development/conventions.md#ui). Components: `page.tsx` and `settings-shell.tsx` in `packages/ui`. The order of the pages is in one place, `apps/web/src/features/settings/settings-pages.ts`.

## Pages, groups and patterns

| Group | Page | Pattern |
| --- | --- | --- |
| | Overview | Report: harnesses |
| **You** | Git accounts | List of hosts |
| | SSH keys | List, and a form to add one |
| **Agents** | Harness accounts | Lists, and what each subscription has left |
| | Account pools | List of accounts for each pool |
| | Connectors | List with detail |
| | Skills | List with detail |
| | Plugins | List with detail |
| **Compute** | Compute providers | List with detail |
| | Connections | List with detail |
| **Automation** | API tokens | List |
| | Webhooks | List with detail |
| | Events | List with detail |
| **Organization** | Members | Tables |
| | Rules and limits | Rows in sections, each changed in a dialog with a preview |
| | Usage | Report |
| | Audit log | Report |

The groups go from what a person sets up for themselves to what an administrator does for everybody. Nobody sees a page that they may not use, and a group without pages is left out.

## Rules

- **Header:** a title, one sentence, what state the thing is in, and one main action. Other actions are quieter and stand before it. On a phone the main action is in a bar at the bottom.
- **Three patterns:** a list with a page for each entry, a form in titled sections, a report that nobody changes. No page invents a fourth.
- **One box:** a section has a title above one box. Inside a box there are lines, not frames. Tables and lists are such a box.
- **Lists:** name, status, one sentence, then small facts in one line. A fact that does not tell entries apart is on the page of the entry only. The whole row leads there. The status is always in the same order: whose it is, whether it is on, what is wrong.
- **Forms:** up to 48 rem wide, the label left and the control right where the form has room, the explanation under the control. Every form ends in one bar with **Cancel** and what it does, which stays in sight. The same form in a dialog has its labels on top and the footer of the dialog.
- **Taking away:** disabling and deleting are in a **Danger zone**, the last section of a page, and each asks first. What is off offers **Enable** as its main action.
- **Empty:** what this is for, and one action. The header then has none.
- **Rules and limits** say beside each value where it comes from: the platform, the organization, the project or the person.
