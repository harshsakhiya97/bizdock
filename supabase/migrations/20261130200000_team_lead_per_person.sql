-- Team lead is a person, not a role: "Is lead" on a member, "For lead" on a KRA.
-- A merged lead role keeps its row (nothing deleted) and points at the role it was merged into.
alter table public.tenant_members add column if not exists is_team_lead boolean not null default false;
alter table public.kras add column if not exists for_lead boolean not null default false;
alter table public.roles add column if not exists merged_into uuid references public.roles(id) on delete set null;

