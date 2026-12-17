-- Leads: Inbound or Outbound (Dr. Amiett Kumar's Personal Branding asks it on add / edit and filters by it).
-- Only adds a column; empty for every lead until it's picked.
alter table public.leads add column lead_direction text check (lead_direction in ('inbound', 'outbound'));
