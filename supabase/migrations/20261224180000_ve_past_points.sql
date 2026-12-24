-- Video Editing: points from before the module (the client's sheet), one total per person per month.
-- No videos behind them. member_id is null for people who have left (kept by name only).
create table if not exists public.ve_past_points (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid references public.tenant_members(id) on delete set null,
  person_name text not null,
  month date not null check (extract(day from month) = 1),
  points numeric not null default 0,
  counted_from date,          -- joined that month: the target counts from this day
  partial boolean not null default false,  -- marked yellow in the sheet (part of the month)
  created_at timestamptz not null default now(),
  unique (tenant_id, person_name, month)
);
alter table public.ve_past_points enable row level security;
-- the team's leads, the Owner and Admin / HR see all; an editor sees their own
drop policy if exists "ve_past_points: read" on public.ve_past_points;
create policy "ve_past_points: read" on public.ve_past_points for select to authenticated
  using (private.ve_lead(tenant_id) or (member_id is not null and member_id = private.my_member_id(tenant_id)));
grant select on public.ve_past_points to authenticated;

-- Amiett: Editors Points Table, Jan 2026 to Nov 2026
do $$
declare
  t uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e';
begin
  if not exists (select 1 from public.tenants where id = t) then return; end if;
  insert into public.ve_past_points (tenant_id, member_id, person_name, month, points, counted_from, partial)
  select t, x.member_id::uuid, x.name, make_date(2026, x.m, 1), x.p, x.cf::date, x.part
  from (values
    -- Abhishek Saini
    ('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',1,64.0,null,false),('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',2,80.0,null,false),
    ('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',3,92.0,null,false),('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',4,95.5,null,false),
    ('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',5,103.5,null,false),('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',6,77.0,null,false),
    ('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',7,91.0,null,false),('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',8,79.5,null,false),
    ('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',9,93.0,null,false),('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',10,91.0,null,false),
    ('2f2f4f9b-519c-432f-8d74-75f327d1a80c','Abhishek Saini',11,90.0,null,false),
    -- Shivani
    ('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',1,97.5,null,false),('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',2,104.5,null,false),
    ('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',3,106.0,null,false),('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',4,104.5,null,false),
    ('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',5,102.0,null,false),('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',6,112.5,null,false),
    ('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',7,100.0,null,false),('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',8,81.0,null,true),
    ('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',9,102.0,null,false),('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',10,57.5,null,true),
    ('d85df753-90ca-405b-a059-b6336c2859c0','Shivani',11,95.5,null,false),
    -- Abhishek Mali
    ('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',1,84.0,null,false),('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',2,104.5,null,false),
    ('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',3,95.0,null,false),('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',4,92.5,null,false),
    ('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',5,36.0,null,true),('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',6,83.5,null,false),
    ('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',7,82.0,null,false),('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',8,57.5,null,true),
    ('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',9,85.0,null,false),('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',10,77.5,null,false),
    ('8c0412bc-f7b5-454b-ad58-b33869dbce7c','Abhishek Mali',11,81.5,null,false),
    -- Rajdeep (joined 13 Apr)
    ('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',4,38.5,'2026-04-13',true),('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',5,83.5,null,false),
    ('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',6,93.5,null,false),('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',7,80.0,null,false),
    ('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',8,79.0,null,false),('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',9,93.0,null,false),
    ('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',10,92.5,null,false),('34f2d812-1206-423a-93fe-0c78eef8a566','Rajdeep',11,93.5,null,false),
    -- Aryan (joined 4 May)
    ('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',5,71.0,'2026-05-04',false),('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',6,108.0,null,false),
    ('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',7,100.0,null,false),('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',8,66.5,null,true),
    ('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',9,101.0,null,false),('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',10,90.5,null,false),
    ('df695e1f-58b6-4092-b285-fb8a44e80c8f','Aryan',11,84.0,null,false),
    -- Savita
    ('8199ea3f-11ca-4756-b0b8-9280e0c49c63','Savita',7,9.5,null,true),('8199ea3f-11ca-4756-b0b8-9280e0c49c63','Savita',8,55.5,null,false),
    ('8199ea3f-11ca-4756-b0b8-9280e0c49c63','Savita',9,94.5,null,false),('8199ea3f-11ca-4756-b0b8-9280e0c49c63','Savita',10,84.5,null,false),
    ('8199ea3f-11ca-4756-b0b8-9280e0c49c63','Savita',11,86.5,null,false),
    -- Varsha (joined 17 Sept)
    ('e12bbff3-6d57-479f-87f9-a703d827728b','Varsha',9,16.5,'2026-09-17',true),('e12bbff3-6d57-479f-87f9-a703d827728b','Varsha',10,75.5,null,false),
    ('e12bbff3-6d57-479f-87f9-a703d827728b','Varsha',11,90.5,null,false),
    -- Rajesh (joined 16 Nov)
    ('b7f2f15d-9f04-43df-b943-f5efb8200a5b','Rajesh',11,33.0,'2026-11-16',true),
    -- left the company
    (null,'Dev',1,88.0,null,false),(null,'Dev',2,76.0,null,false),(null,'Dev',3,36.0,null,false),
    (null,'Parth',1,44.0,null,false),(null,'Parth',2,74.5,null,false),(null,'Parth',3,83.0,null,false),
    (null,'Ram',1,68.0,null,false),(null,'Ram',2,83.0,null,false),(null,'Ram',3,101.0,null,false),(null,'Ram',4,84.0,null,false),
    (null,'Ram',5,81.0,null,false),(null,'Ram',6,94.0,null,false),(null,'Ram',7,82.5,null,false),
    (null,'Sachin',3,7.5,null,false),(null,'Sachin',4,62.5,null,false),(null,'Sachin',5,80.5,null,false),(null,'Sachin',6,83.5,null,false),(null,'Sachin',7,49.0,null,false),
    (null,'Yashish Agarwal',4,34.0,null,false),(null,'Yashish Agarwal',5,82.5,null,false),(null,'Yashish Agarwal',6,92.0,null,false),(null,'Yashish Agarwal',7,76.5,null,false)
  ) as x(member_id, name, m, p, cf, part)
  on conflict (tenant_id, person_name, month) do nothing;
end $$;
