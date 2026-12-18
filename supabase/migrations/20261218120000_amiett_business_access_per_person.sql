-- Dr. Amiett Kumar: teams are company-wide, not per business. Personal Branding was tied to two teams
-- (Administration / HR, PR / Collaboration) by 20261202170000, so every Team Members save put business access back
-- from teams and removed what was ticked for a person. Now which businesses a person works in is only their own
-- Businesses tick. Nobody's current access changes (their member_businesses rows stay as they are).
-- Was: allowed_roles = {18facb16-3783-424a-a4cd-15afe8b61507,063b208b-a99b-4453-8d34-f75ac6eecc35}
update public.businesses set allowed_roles = '{}'
 where id = '93c7b51f-5371-4cad-9cc6-038421a5a645' and tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
