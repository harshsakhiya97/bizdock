-- Who may add a purchase on a lead (Dr. Amiett Kumar: only Sourav, Harshit and Harsh). A switch per team member,
-- not a role permission, since the Owner passes every permission. Only adds a column; off for everyone else.
alter table public.tenant_members add column can_add_purchases boolean not null default false;
update public.tenant_members tm set can_add_purchases = true
  from public.profiles p
 where p.id = tm.user_id and tm.tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and p.full_name in ('Sourav', 'Harshit', 'Harsh');
