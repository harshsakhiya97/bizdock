-- Everything that comes from Zoho is marked Zoho: leads (also ones that were already in BizDock) and products get the
-- tag "Zoho"; purchases, follow-ups, invoices and notes (no tags there) say "From Zoho" / "Zoho" in their note.
do $$
declare def text;
begin
  -- leads: an existing lead matched by phone / email gets the tag too
  def := pg_get_functiondef('private.zoho_map_person(public.zoho_records, uuid)'::regprocedure);
  if position('tags = case when ''Zoho'' = any' in def) = 0 then
    def := replace(def, E'      notes = coalesce(nullif(l.notes, \'\'), private.zt(d -> \'Description\')),\n',
                        E'      notes = coalesce(nullif(l.notes, \'\'), private.zt(d -> \'Description\')),\n      tags = case when \'Zoho\' = any (coalesce(l.tags, \'{}\')) then l.tags else array_append(coalesce(l.tags, \'{}\'), \'Zoho\') end,\n');
    if position('tags = case when ''Zoho'' = any' in def) = 0 then raise exception 'zoho_map_person: text not found'; end if;
    execute def;
  end if;

  def := pg_get_functiondef('private.zoho_map_one(public.zoho_records, uuid)'::regprocedure);
  if position('array[''Zoho'']::text[]' in def) = 0 then
    -- products: tag Zoho (new and matched)
    def := replace(def, 'insert into public.products (tenant_id, business_id, name, code, description, price, is_active, kind, source, external_ref)',
                        'insert into public.products (tenant_id, business_id, name, code, description, price, is_active, kind, source, external_ref, tags)');
    def := replace(def, E'\'product\', \'zoho\', \'zoho:\' || r.zoho_id)\n      returning id into lid;',
                        E'\'product\', \'zoho\', \'zoho:\' || r.zoho_id, array[\'Zoho\']::text[])\n      returning id into lid;');
    def := replace(def, E'external_ref = coalesce(external_ref, \'zoho:\' || r.zoho_id) where id = lid;',
                        E'external_ref = coalesce(external_ref, \'zoho:\' || r.zoho_id),\n             tags = case when \'Zoho\' = any (coalesce(tags, \'{}\')) then tags else array_append(coalesce(tags, \'{}\'), \'Zoho\') end where id = lid;');
    -- purchases: "From Zoho" in the note
    def := replace(def, E'\'active\', private.zt(d -> \'Description\'), \'zoho:deal:\' || r.zoho_id)',
                        E'\'active\', concat_ws(\' · \', \'From Zoho\', private.zt(d -> \'Description\')), \'zoho:deal:\' || r.zoho_id)');
    -- follow-ups: "Zoho" first in the note
    def := replace(def, E'st := concat_ws(\' · \', private.zt(d -> \'Subject\'),',
                        E'st := concat_ws(\' · \', \'Zoho\', private.zt(d -> \'Subject\'),');
    if position('array[''Zoho'']::text[]' in def) = 0 or position('''From Zoho'', private.zt(d -> ''Description'')' in def) = 0
       or position('concat_ws('' · '', ''Zoho'', private.zt(d -> ''Subject'')' in def) = 0 then
      raise exception 'zoho_map_one: text not found';
    end if;
    execute def;
  end if;
end $$;
