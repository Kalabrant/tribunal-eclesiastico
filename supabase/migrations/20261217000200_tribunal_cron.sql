-- Un minuto de tolerancia. Solo se llama a la función cuando hay trabajo pendiente.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create function agenda.dispatch_due()
returns void language plpgsql security invoker set search_path = '' as $$
declare
  ref text;
  once_id uuid;
begin
  delete from agenda.tickets where expiry < now();
  select project_ref into ref from agenda.settings;
  if ref is null or not exists (
    select from agenda.notices where (state='queued' and due_at<=now())
      or (state='sending' and claimed_at<now()-interval '5 minutes')
  ) then return; end if;
  insert into agenda.tickets default values returning id into once_id;
  perform net.http_post(
    url := 'https://'||ref||'.supabase.co/functions/v1/agenda/api/dispatch',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object('ticket',once_id),
    timeout_milliseconds := 20000
  );
end $$;
revoke all on function agenda.dispatch_due() from public, anon, authenticated;
select cron.schedule('tribunal_avisos_whatsapp', '* * * * *', 'select agenda.dispatch_due()');
