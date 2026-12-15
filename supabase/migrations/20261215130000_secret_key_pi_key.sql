-- TagMango's Platform Integrations key (pi_key) is a secret too: masked in the app, copied only with Copy
create or replace function private.integration_secret_keys()
returns text[] language sql immutable set search_path to '' as $$
  select array['api_key','access_token','key_secret','client_secret','developer_token','refresh_token','api_token','webhook_secret',
               'youtube_api_key','meta_ig_token','apify_token','google_client_secret','fb_app_secret','pi_key']
$$;
