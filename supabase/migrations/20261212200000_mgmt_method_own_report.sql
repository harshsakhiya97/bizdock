-- Reports: The Manifest Anything Method gets its own report (/mgmt/method), so it is no longer in Advanced courses ('adv');
-- 'other' still leaves it out (a course with a report of its own).
create or replace function private.mgmt_group_match(p_group text, p_name text, p_cg text)
returns boolean language sql immutable set search_path = '' as $$
  select case p_group
    when 'dm' then coalesce(p_name, '') ilike 'Dark Meditation%'
    when 'as' then coalesce(p_name, '') ~* '^\s*Aadhy[a]+\s+Shakti'
    when 'adv' then coalesce(p_name, '') in ('Advanced NLP: Neuro-Linguistic Programming Complete Masterclass', 'Advanced Law of Attraction & Manifestation Course',
                                             'Advanced Ho`oponopono Masterclass',
                                             'The NLP Decode: 7 Day Framework to Reset Your Life', 'Advanced Art of Money Manifestation')
    when 'other' then not (private.mgmt_prog_match('ss', p_name, p_cg) or private.mgmt_prog_match('dmm', p_name, p_cg) or private.mgmt_prog_match('mog', p_name, p_cg)
                           or coalesce(p_cg, '') in ('Academy', 'Inner Circle') or coalesce(p_name, '') in ('VISION BOARD 2027', 'Power of Vision Board')
                           or coalesce(p_name, '') ilike 'MAA:%' or coalesce(p_name, '') ilike 'Dark Meditation%' or coalesce(p_name, '') ~* '^\s*Aadhy[a]+\s+Shakti'
                           or coalesce(p_name, '') in ('Advanced NLP: Neuro-Linguistic Programming Complete Masterclass', 'Advanced Law of Attraction & Manifestation Course',
                                             'Advanced Ho`oponopono Masterclass', 'The Manifest Anything Method | Advanced Law of Attraction & Manifestation Program',
                                             'The NLP Decode: 7 Day Framework to Reset Your Life', 'Advanced Art of Money Manifestation'))
    else false end
$$;
