-- Solo se provisiona el contenedor. Los archivos se gestionan exclusivamente
-- por la API de Storage con rutas aleatorias y sin enlaces públicos.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('expedientes','expedientes',false,10485760,array[
  'application/pdf','image/jpeg','image/png','image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);

create table causas.scan_sessions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references causas.cases(id),
  case_revision integer not null,
  created_by uuid not null references causas.profiles(id),
  owner_session uuid not null,
  token_hash text not null unique check(length(token_hash)=64),
  title text not null check(length(btrim(title)) between 1 and 120),
  category text not null check(category in ('inicio','partes','pruebas','actuaciones','sentencia','comunicaciones','otros')),
  reserved boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '15 minutes'),
  cancelled_at timestamptz,
  used_at timestamptz,
  upload_id uuid,
  check (used_at is null or cancelled_at is null)
);
create index scans_by_case on causas.scan_sessions(case_id);
create index scans_by_owner on causas.scan_sessions(created_by,owner_session);

create table causas.documents (
  id uuid primary key,
  case_id uuid not null references causas.cases(id),
  title text not null check(length(btrim(title)) between 1 and 120),
  category text not null check(category in ('inicio','partes','pruebas','actuaciones','sentencia','comunicaciones','otros')),
  reserved boolean not null,
  extension text not null check(extension in ('pdf','jpg','png','webp','docx','xlsx')),
  size integer not null check(size between 1 and 10485760),
  created_by uuid not null references causas.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  scan_id uuid unique references causas.scan_sessions(id),
  revision integer not null default 1,
  check (scan_id is null or extension='pdf')
);
create index documents_by_case on causas.documents(case_id,created_at desc);
create index documents_by_owner on causas.documents(created_by);

create table causas.document_events (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references causas.documents(id),
  actor_id uuid not null references causas.profiles(id),
  action text not null check(action in ('upload','scan','edit','download')),
  revision integer not null,
  recorded_at timestamptz not null default clock_timestamp()
);
create index document_events_document on causas.document_events(document_id,recorded_at desc);
create index document_events_actor on causas.document_events(actor_id);

alter table causas.scan_sessions enable row level security;
alter table causas.documents enable row level security;
alter table causas.document_events enable row level security;
revoke all on causas.scan_sessions,causas.documents,causas.document_events from public,anon,authenticated,service_role;
grant select,insert,update(cancelled_at,used_at,upload_id) on causas.scan_sessions to service_role;
grant select,insert,update(title,category,reserved,revision) on causas.documents to service_role;
grant insert on causas.document_events to service_role;

-- El QR autoriza exclusivamente una entrega. El teléfono no elige causa,
-- clasificación ni autor y nunca recibe datos del expediente.
create function public.tribunal_expedientes(op text,data jsonb,actor uuid,session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  staff causas.profiles;
  target causas.cases;
  doc causas.documents;
  scan causas.scan_sessions;
  staff_access boolean;
  items jsonb;
  parent_id uuid;
  is_scan boolean := op in ('check_scan','claim_scan','release_scan','save_scan');
  kind text;
begin
  if is_scan then
    select * into scan from causas.scan_sessions s where s.token_hash=data->>'digest' for update;
    if not found or scan.used_at is not null or scan.cancelled_at is not null or scan.expires_at<=clock_timestamp()
      then return '{"error":"expired"}'; end if;
    if op='release_scan' then
      update causas.scan_sessions set upload_id=null where id=scan.id and upload_id=(data->>'uploadId')::uuid;
      return '{"ok":true}';
    end if;
    select * into staff from causas.profiles p where p.id=scan.created_by and p.active for share;
    if not found or not causas.session_valid(staff.user_id,scan.owner_session,staff.email,staff.valid_after)
      then return '{"error":"expired"}'; end if;
    parent_id := scan.case_id;
  else
    select * into staff from causas.profiles p where p.user_id=actor and p.active for share;
    if not found or not causas.session_valid(actor,session_key,staff.email,staff.valid_after)
      then return '{"error":"forbidden"}'; end if;
    if staff.role not in ('coordinador','notaria','asesor') then return '{"error":"forbidden"}'; end if;
    if op='edit' and staff.role='asesor' then return '{"error":"forbidden"}'; end if;
    if op='cancel' then
      update causas.scan_sessions set cancelled_at=clock_timestamp()
        where id=(data->>'id')::uuid and created_by=staff.id and owner_session=session_key
          and used_at is null and cancelled_at is null;
      if not found then return '{"error":"missing"}'; end if;
      return '{"ok":true}';
    elsif op in ('download','edit') then
      select case_id into parent_id from causas.documents where id=(data->>'id')::uuid;
    else
      parent_id := (data->>'caseId')::uuid;
    end if;
  end if;

  staff_access := staff.role in ('coordinador','notaria');
  select * into target from causas.cases c where c.id=parent_id
    and (staff_access or (staff.role='asesor' and c.advisor_id=staff.id)) for share;
  if is_scan then
    if not found or target.stage='archivada' or target.revision<>scan.case_revision
      or (scan.reserved and not staff_access) then return '{"error":"expired"}'; end if;
    if op='save_scan' then
      if scan.upload_id is null or scan.upload_id is distinct from (data->>'uploadId')::uuid
        then return '{"error":"expired"}'; end if;
      update causas.scan_sessions set used_at=clock_timestamp() where id=scan.id;
      insert into causas.documents(id,case_id,title,category,reserved,extension,size,created_by,scan_id)
        values(scan.upload_id,target.id,scan.title,scan.category,scan.reserved,'pdf',
          (data->>'size')::integer,staff.id,scan.id) returning * into doc;
      insert into causas.document_events(document_id,actor_id,action,revision)
        values(doc.id,staff.id,'scan',doc.revision);
    else
      if scan.upload_id is not null then return '{"error":"expired"}'; end if;
      if op='claim_scan' then
        update causas.scan_sessions set upload_id=(data->>'uploadId')::uuid where id=scan.id;
      end if;
    end if;
    return '{"ok":true}';
  end if;
  if not found then return '{"error":"missing"}'; end if;

  if op='list' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',d.id,'title',d.title,'category',d.category,'reserved',d.reserved,
      'extension',d.extension,'size',d.size,'createdAt',d.created_at,
      'authorName',p.name,'revision',d.revision,'scanId',d.scan_id,
      'source',case when d.scan_id is null then 'upload' else 'scan' end
    ) order by d.created_at desc,d.id),'[]'::jsonb) into items
    from causas.documents d join causas.profiles p on p.id=d.created_by
      where d.case_id=target.id and (staff_access or not d.reserved);
    return jsonb_build_object('documents',items);
  end if;
  if op='download' then
    select * into doc from causas.documents d where d.id=(data->>'id')::uuid
      and d.case_id=target.id and (staff_access or not d.reserved) for share;
    if not found then return '{"error":"missing"}'; end if;
    insert into causas.document_events(document_id,actor_id,action,revision)
      values(doc.id,staff.id,'download',doc.revision);
    return jsonb_build_object('id',doc.id,'extension',doc.extension,'size',doc.size);
  end if;
  if target.stage='archivada' then return '{"error":"invalid"}'; end if;
  if (op='edit' or (data->>'reserved')::boolean) and not staff_access
    then return '{"error":"forbidden"}'; end if;

  if op='issue' then
    insert into causas.scan_sessions(case_id,case_revision,created_by,owner_session,token_hash,title,category,reserved)
      values(target.id,target.revision,staff.id,session_key,data->>'digest',
        btrim(data->>'title'),data->>'category',(data->>'reserved')::boolean)
      returning * into scan;
    return jsonb_build_object('id',scan.id,'expiresAt',scan.expires_at);
  elsif op='prepare' then
    return jsonb_build_object('revision',target.revision);
  elsif op='save' then
    if target.revision is distinct from (data->>'revision')::int then return '{"error":"stale"}'; end if;
    insert into causas.documents(id,case_id,title,category,reserved,extension,size,created_by)
      values((data->>'uploadId')::uuid,target.id,btrim(data->>'title'),data->>'category',
        (data->>'reserved')::boolean,data->>'extension',(data->>'size')::int,staff.id)
      returning * into doc;
    kind := 'upload';
  elsif op='edit' then
    select * into doc from causas.documents d where d.id=(data->>'id')::uuid and d.case_id=target.id for update;
    if not found then return '{"error":"missing"}'; end if;
    if doc.revision is distinct from (data->>'revision')::int then return '{"error":"stale"}'; end if;
    update causas.documents set title=btrim(data->>'title'),category=data->>'category',
      reserved=(data->>'reserved')::boolean,revision=revision+1 where id=doc.id returning * into doc;
    kind := 'edit';
  else
    return '{"error":"invalid"}';
  end if;
  insert into causas.document_events(document_id,actor_id,action,revision)
    values(doc.id,staff.id,kind,doc.revision);
  return '{"ok":true}';
exception
  when invalid_text_representation or check_violation or not_null_violation or foreign_key_violation
    or numeric_value_out_of_range or unique_violation then return '{"error":"invalid"}';
end $$;

revoke all on function public.tribunal_expedientes(text,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.tribunal_expedientes(text,jsonb,uuid,uuid) to service_role;
