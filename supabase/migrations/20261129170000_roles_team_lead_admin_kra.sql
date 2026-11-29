-- A role can be a team lead (leads every team its person is in: sees, verifies and rates them) or admin (Admin / HR:
-- sees all teams, approves scorecards and requests). KRAs belong to a role (kra_sets.role_id; designation = role name).
alter table public.roles add column if not exists is_lead boolean not null default false;
alter table public.roles add column if not exists is_admin boolean not null default false;
alter table public.kra_sets add column if not exists role_id uuid references public.roles(id) on delete set null;
create index if not exists kra_sets_role on public.kra_sets (role_id);

-- Dr. Amiett Kumar (applied 29 Nov 2026): Business Manager → Admin / HR (admin, Owner's access minus settings / deleting
-- businesses), Accounts → Accountant, Caller → Customer Support Executive; added Video Editing Lead, Social Media Lead,
-- PR / Collaboration, Coach Lead (leads, Business Manager's access) and Video Editor, Social Media Executive, Quality Auditor,
-- IT Executive, DOP, Sales Executive, Coach (members, Caller's access). KRA lists renamed to the roles
-- (Admin / HR Manager → Admin / HR, PR / Collaboration Executive → PR / Collaboration, Finance Executive → Accountant)
-- and linked by role_id. Default password for new logins set. Team added with placeholder logins (ma.<name>@example.com)
-- by the one-off seed-team function (now switched off).
