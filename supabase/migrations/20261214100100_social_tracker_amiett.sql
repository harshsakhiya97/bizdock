-- Social media tracker: Dr. Amiett Kumar's 16 accounts (from AI EMP's Tara, read on 14 Dec 2026) and that reading as day 1.
-- Sections: 'Amiett' (his own brand and Manifest Anything) and 'Readers Books Club'. Safe to run twice.
-- Also switches the tracker on for Amiett: the 'social-tracker' flag, the Reports page /mgmt/social, and the System Connections box.
update public.tenants set extra_pages = extra_pages || array(select x from unnest(array['social-tracker','/mgmt/social']) x where not (x = any(coalesce(extra_pages,'{}'))))
  where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
update public.tenants set connections = coalesce(connections, '{}'::jsonb) || jsonb_build_object('social_tracker', jsonb_build_object('allowed', true))
  where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
insert into public.social_accounts (tenant_id, platform, handle, url, label, mine, main, grp, profile, status)
select v.t, v.platform, v.handle, v.url, v.label, true, false, v.grp, jsonb_build_object('name', v.pname), 'new' from (values
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'facebook', 'amiettkumar', 'https://www.facebook.com/amiettkumar', 'Amiett - FB Page', 'Amiett', 'Dr Amiett Kumar'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'facebook', 'readersbooksclub', 'https://www.facebook.com/readersbooksclub', 'RBC - FB Page (Readers Books Club)', 'Readers Books Club', 'Readers Books Club | Delhi'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'instagram', 'amiettkumar', 'https://www.instagram.com/amiettkumar/', 'Amiett - Insta', 'Amiett', 'Dr Amiett Kumar'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'instagram', 'readersbooksclub', 'https://www.instagram.com/readersbooksclub/', 'RBC - Insta (Readers Books Club)', 'Readers Books Club', 'Amiett Kumar | Readers Books Club'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'instagram', 'sampannsadhana', 'https://www.instagram.com/sampannsadhana/', 'Amiett - Insta (Sampann Sadhana)', 'Amiett', 'Sampann Sadhana | Dr Amiett Kumar'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'instagram', 'sampannsadhanaseva', 'https://www.instagram.com/sampannsadhanaseva/', 'Amiett - Insta (Sampann Sadhana Seva)', 'Amiett', 'Sampann Sadhana Seva'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'linkedin', 'amiettkumar', 'https://www.linkedin.com/in/amiettkumar/', 'Amiett - LinkedIn', 'Amiett', 'Dr Amiett Kumar'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'linkedin_company', 'readersbooksclub', 'https://www.linkedin.com/company/readersbooksclub/', 'RBC - LinkedIn Company', 'Readers Books Club', 'Readers Books Club'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'linkedin_company', 'manifest-anything-pvt-ltd', 'https://www.linkedin.com/company/manifest-anything-pvt-ltd/', 'Manifest Anything - LinkedIn Company', 'Amiett', 'Manifest Anything Pvt. Ltd.'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'telegram', 'readersbooksclub', 'https://t.me/readersbooksclub', 'RBC - Telegram (Readers Books Club)', 'Readers Books Club', 'Readers Books Club'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'x', 'dramiettkumar', 'https://x.com/dramiettkumar', 'Amiett - X', 'Amiett', 'Dr Amiett Kumar'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'x', 'readerbooksclub', 'https://x.com/readerbooksclub', 'RBC - X (Readers Books Club)', 'Readers Books Club', 'Readers Books Club'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'youtube', 'UCgI26KNITusiGOFL6MLz_8Q', 'https://www.youtube.com/channel/UCgI26KNITusiGOFL6MLz_8Q', 'RBC - YT (Readers Books Club)', 'Readers Books Club', 'Readers Books Club'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'youtube', '@AmiettKumar', 'https://www.youtube.com/@AmiettKumar', 'Amiett - YT (Dr. Amiett Kumar)', 'Amiett', 'Dr Amiett Kumar'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'youtube', '@AmiettKumarLive', 'https://www.youtube.com/@AmiettKumarLive', 'Amiett - YT (AK Live)', 'Amiett', 'Dr Amiett Kumar Live'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, 'youtube', '@AmiettKumarPodcast', 'https://www.youtube.com/@AmiettKumarPodcast', 'Amiett - YT (AK Podcast)', 'Amiett', 'Dr Amiett Kumar Podcast')
) v(t, platform, handle, url, label, grp, pname)
where not exists (select 1 from public.social_accounts a where a.tenant_id = v.t and a.platform = v.platform and lower(ltrim(a.handle,'@')) = lower(ltrim(v.handle,'@')) and a.archived_at is null);

-- 14 Dec 2026 reading (AI EMP) as day 1, so the 1-day change shows from tomorrow; YouTube counts are the public rounded ones
insert into public.social_snaps (tenant_id, account_id, day, followers, posts, views, extra)
select a.tenant_id, a.id, date '2026-12-14', v.f, v.p, v.v, jsonb_build_object('from', 'AI EMP import') from (values
  ('facebook', 'amiettkumar', 138741, null, null),
  ('facebook', 'readersbooksclub', 450771, null, null),
  ('instagram', 'amiettkumar', 534134, 2869, null),
  ('instagram', 'readersbooksclub', 416706, 3885, null),
  ('instagram', 'sampannsadhana', 7009, 323, null),
  ('instagram', 'sampannsadhanaseva', 721, 35, null),
  ('linkedin', 'amiettkumar', 21464, null, null),
  ('linkedin_company', 'readersbooksclub', 1504, null, null),
  ('linkedin_company', 'manifest-anything-pvt-ltd', 139, null, null),
  ('telegram', 'readersbooksclub', 24800, null, null),
  ('x', 'dramiettkumar', 389, 1564, null),
  ('x', 'readerbooksclub', 1557, 3283, null),
  ('youtube', 'UCgI26KNITusiGOFL6MLz_8Q', 3370000, 2146, 415537897),
  ('youtube', '@AmiettKumar', 1100000, 2733, 298455543),
  ('youtube', '@AmiettKumarLive', 38800, 34, 3552959),
  ('youtube', '@AmiettKumarPodcast', 160000, 23, 325742)
) v(platform, handle, f, p, v)
join public.social_accounts a on a.tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and a.platform = v.platform and a.handle = v.handle and a.archived_at is null
on conflict (account_id, day) do nothing;
