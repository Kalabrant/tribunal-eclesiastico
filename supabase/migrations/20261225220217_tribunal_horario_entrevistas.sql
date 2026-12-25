-- El horario de atención general se conserva. Estas reglas solo afectan a entrevistas.
-- Los límites 08:00 y 12:00 ya se validan en agenda.slots.
alter table agenda.slots add constraint entrevista_media_hora check (
  starts_at >= timestamptz '2027-01-05 08:00:00 America/Caracas'
  and extract(isodow from starts_at at time zone 'America/Caracas') between 2 and 4
  and extract(minute from starts_at at time zone 'America/Caracas') in (0,30)
  and extract(second from starts_at at time zone 'America/Caracas') = 0
  and ends_at = starts_at + interval '30 minutes'
);

-- Incluir el historial de retirados para que la renovación respete cada excepción.
create index slots_start_history on agenda.slots(starts_at);

create function agenda.publish_interviews(
  local_day date default (now() at time zone 'America/Caracas')::date
) returns integer language sql security invoker set search_path = '' as $$
  with days as (
    select greatest(local_day, date '2027-01-05') + n as day
    from generate_series(0,27) as dates(n)
  ), candidates as (
    select (day + time '08:00' + n * interval '30 minutes') at time zone 'America/Caracas' as start_time
    from days cross join generate_series(0,7) as times(n)
    where extract(isodow from day) between 2 and 4
  ), added as (
    insert into agenda.slots (starts_at,ends_at)
    select start_time, start_time + interval '30 minutes' from candidates
    where start_time > now()
      and not exists (select from agenda.slots s where s.starts_at=start_time)
    order by start_time
    on conflict do nothing
    returning 1
  )
  select count(*)::integer from added
$$;
revoke all on function agenda.publish_interviews(date) from public, anon, authenticated, service_role;

-- En producción cron.timezone es GMT. Las 04:00 UTC corresponden a medianoche en Maracaibo.
select cron.schedule('tribunal_entrevistas', '0 4 * * *', 'select agenda.publish_interviews()');
select agenda.publish_interviews();
