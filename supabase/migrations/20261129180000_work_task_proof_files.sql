-- Task proof: an optional uploaded file (private bucket task-proof, path <tenant_id>/<task_id>/<file>), next to the link / note.
alter table public.work_tasks add column if not exists proof_file text;
alter table public.work_tasks add column if not exists proof_file_name text;

insert into storage.buckets (id, name, public, file_size_limit)
values ('task-proof', 'task-proof', false, 26214400)
on conflict (id) do nothing;

drop policy if exists "task-proof: read" on storage.objects;
create policy "task-proof: read" on storage.objects for select to authenticated
  using (bucket_id = 'task-proof' and private.is_member(((storage.foldername(name))[1])::uuid));
drop policy if exists "task-proof: insert" on storage.objects;
create policy "task-proof: insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'task-proof' and private.is_member(((storage.foldername(name))[1])::uuid));
