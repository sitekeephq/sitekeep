# Project creators

A narrow, per-user right: **Can Create Projects** lets someone who is not a system administrator
(for example a customer's contact person) start new projects. Without it, only system
administrators create projects. Community ([map](../MAP.md#2-community-or-enterprise)); the same in
every edition.

Code: column `users.can_create_projects` (migration `0088_project_creators`, default off);
`mayCreateProjects()` in `packages/shared/src/core/types.ts` (web and server);
`requireProjectCreator()` in `apps/server/src/core/security/system-roles.ts`.

## Giving the right

**Administration → Users and Companies**, a system administrator only:

- **Allow Project Creation** / **Remove Project Creation** on the user's row (`PATCH /users/:id`
  `{ canCreateProjects }`); the row shows the **Project Creator** badge, and the **Project creators**
  filter lists them;
- the **Can Create Projects** box when creating a user (`POST /users` `{ canCreateProjects }`).

A system administrator can always create projects, so the right is neither shown nor offered for
them. The change is written to the [audit log](AUDIT_LOG.md) as `user.updated` / `user.created` with
`details.canCreateProjects`, and the [security log](SECURITY_LOG.md) lists it under *Permissions and
roles*. Anyone else gets 403 from these routes.

The current-user payload (`GET /auth/me`, the sign-in answer) carries `canCreateProjects`, so the web
app knows whether to offer **New Project**.

## What a project creator can do

- **New Project** on the home page, with every path of the
  [set-up wizard](PROJECT_SETUP_WIZARD.md): Quick Create, the Setup Wizard and Copy From a Project.
  The routes: `POST /projects`, `POST /projects/from-template`, `POST /projects/setup/preview`,
  `POST /projects/setup/people-file` and `POST /projects/from-project`.
- The [company template library](PROJECT_TEMPLATES.md#company-library) appears among the
  templates (`GET /templates`, `GET /templates/lib:<id>`); managing the library stays in
  Administration.
- The creator becomes the new project's **project administrator** (as a system administrator who
  creates a project does) and runs it from Project Settings like any project administrator:
  members, [invitations](INVITATIONS.md), roles, folders.

## Limits

The right adds project creation and nothing else:

- **No Administration.** The menu entry is not shown, `/administration` goes back to the home page,
  and every `/admin/*`, user, company-directory and settings write still needs System Administrator
  rights (403).
- **No other projects.** The project list shows only the projects the person is a member of; a
  project they do not administer cannot be copied (404, as for any project they cannot see).
- **Companies they can see.** On the wizard's parties step a creator picks among the companies they
  can see (their own and those of their active projects, as `GET /companies` answers). A request
  that names another company is refused (`400`, same answer as an unknown company); copying a project
  leaves out a company the creator cannot see. Adding a new company to the directory stays with
  system administrators, so **New company…** is not offered to them.
- **Not a restore.** Restoring a [project package](PROJECT_EXPORT.md) (`POST /project-imports`) stays
  with system administrators: it brings back a whole project with its people, history and files.
- **Not deleting or archiving.** Deleting a project (Projects list) and archiving / unarchiving
  (Administration → Projects) stay with system administrators.

Removing the right stops new projects; projects created earlier stay with their members and
administrators.

## Tests

| What | Where |
|---|---|
| Forbidden for plain users on every path; admins as before; toggling admin-only and audited (security log); right on `/auth/me` and `GET /users`; flagged user creates (quick, wizard, copy) and becomes project admin; companies outside their view refused; no admin access; revoking | `apps/server/test/projects/project-creators.test.ts` |
| Admin allows the right on the Users tab → the user sees **Yeni proje**, creates a project and is its administrator; no Administration in the menu or by URL | `e2e/specs/project-creators.spec.ts` |
