-- Un separador por signo mantiene los desplazamientos del texto en los
-- fragmentos. La configuración simple conserva números, siglas y nombres.
create function causas.search_fold(value text)
returns text language sql immutable strict parallel safe security invoker set search_path = '' as $$
  select regexp_replace(
    translate(lower(normalize(value,NFC)), 'áéíóúüàèìòùâêîôûäëïö', 'aeiouuaeiouaeiouaeio'),
    '[^[:alnum:]ñ]', ' ', 'g')
$$;
revoke all on function causas.search_fold(text) from public,anon,authenticated;
grant execute on function causas.search_fold(text) to service_role;

-- El índice nunca almacena el asesor ni la reserva. Se consultan en sus
-- tablas de origen para que los permisos cambien sin reconstruir el índice.
-- Una página en blanco también se registra para distinguirla de un pendiente.
create table causas.document_pages (
  document_id uuid not null references causas.documents(id) on delete cascade,
  page_number smallint not null check (page_number between 1 and 500),
  content text not null check (length(content)<=60000),
  terms tsvector generated always as (
    to_tsvector('pg_catalog.simple'::regconfig, causas.search_fold(content))
  ) stored,
  primary key (document_id,page_number)
);
alter table causas.document_pages enable row level security;
revoke all on causas.document_pages from public,anon,authenticated,service_role;
grant select,insert on causas.document_pages to service_role;
create index document_pages_words on causas.document_pages using gin (terms);
create index document_pages_readable on causas.document_pages(document_id) where terms<>''::tsvector;
-- También buscar en títulos pendientes y respetar los cambios de nombre.
create index document_title_words on causas.documents using gin (
  to_tsvector('pg_catalog.simple'::regconfig,causas.search_fold(title))
);

create function public.tribunal_busqueda(op text,data jsonb,actor uuid,session_key uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  staff causas.profiles;
  manager boolean;
  target_id uuid;
  pages jsonb := data->'pages';
  answer jsonb;
  skip_count integer;
  phrase text;
  query_terms tsquery;
  anchor text;
begin
  if op in ('search','pending','index','prepare_download') then
    select * into staff from causas.profiles p where p.user_id=actor and p.active for share;
    if not found or staff.role not in ('coordinador','notaria','asesor')
      or not causas.session_valid(actor,session_key,staff.email,staff.valid_after)
      then return '{"error":"forbidden"}'; end if;
    manager := staff.role in ('coordinador','notaria');
    if op in ('pending','index') and not manager then return '{"error":"forbidden"}'; end if;
  elsif op is null or op not in ('save','save_scan') then
    return '{"error":"invalid"}';
  end if;

  -- La lectura de Storage puede tardar. No registrar una descarga hasta
  -- repetir la autorización en tribunal_expedientes tras recibir los bytes.
  if op='prepare_download' then
    select jsonb_build_object('id',d.id,'extension',d.extension,'size',d.size) into answer
    from causas.documents d join causas.cases c on c.id=d.case_id
    where d.id=(data->>'id')::uuid and (manager or (staff.role='asesor'
      and c.advisor_id=staff.id and not d.reserved));
    if not found then return '{"error":"missing"}'; end if;
    return answer;
  end if;

  if op in ('save','save_scan','index') then
    if pages is not null then
      if jsonb_typeof(pages)<>'array' then return '{"error":"invalid"}'; end if;
      if jsonb_array_length(pages) not between 1 and 500 or exists (
        select from jsonb_array_elements(pages) p
        having bool_or(jsonb_typeof(p.value)<>'string')
          or max(length(p.value#>>'{}'))>60000 or sum(length(p.value#>>'{}'))>1000000
      ) then return '{"error":"invalid"}'; end if;
    end if;
    if op='index' then
      if pages is null then return '{"error":"invalid"}'; end if;
      -- Solo el personal con acceso completo puede completar documentos
      -- anteriores. El bloqueo serializa dos intentos sobre el mismo archivo.
      select d.id into target_id from causas.documents d where d.id=(data->>'id')::uuid for update;
      if not found then return '{"error":"missing"}'; end if;
      if exists (select from causas.document_pages p where p.document_id=target_id)
        then return '{"error":"stale"}'; end if;
    else
      -- Validación de sesión, revisión, asignación, reserva y QR idéntica
      -- a la carga normal. La creación y sus páginas se confirman juntas.
      answer := public.tribunal_expedientes(op,data-'pages',actor,session_key);
      if answer->>'ok' is distinct from 'true' or pages is null then return answer; end if;
      target_id := (data->>'uploadId')::uuid;
    end if;
    insert into causas.document_pages(document_id,page_number,content)
      select target_id,n,btrim(regexp_replace(normalize(body,NFC),'[[:space:]]+',' ','g'))
      from jsonb_array_elements_text(pages) with ordinality as p(body,n);
    return '{"ok":true}';
  end if;

  skip_count := coalesce((data->>'offset')::integer,0);
  if skip_count<0 then return '{"error":"invalid"}'; end if;
  if op='pending' then
    with remaining as (
      select d.id,d.extension,d.title,c.protocol,d.created_at
      from causas.documents d join causas.cases c on c.id=d.case_id
      where not exists (select from causas.document_pages p where p.document_id=d.id)
    ), batch as (
      select * from remaining order by created_at,id limit 10 offset skip_count
    )
    select jsonb_build_object('total',(select count(*) from remaining),
      'documents',coalesce(jsonb_agg(jsonb_build_object('id',id,'extension',extension,
        'title',title,'protocol',protocol) order by created_at,id),'[]'::jsonb))
    into answer from batch;
    return answer;
  end if;

  if jsonb_typeof(data->'query') is distinct from 'string'
    or length(btrim(data->>'query')) not between 2 and 100 then return '{"error":"invalid"}'; end if;
  phrase := btrim(causas.search_fold(data->>'query'));
  if phrase='' then return '{"error":"invalid"}'; end if;
  query_terms := plainto_tsquery('pg_catalog.simple'::regconfig,phrase);
  anchor := ' '||split_part(phrase,' ',1)||' ';

  -- Un único conjunto autorizado rige resultados, totales y cobertura.
  -- Elegir una sola página por documento antes de recortar fragmentos.
  with visible as materialized (
    select d.id,d.case_id,d.title,d.extension,d.reserved,d.category,d.created_at,
      c.protocol,c.title as case_title
    from causas.documents d join causas.cases c on c.id=d.case_id
    where manager or (staff.role='asesor' and c.advisor_id=staff.id and not d.reserved)
  ), hits as (
    select p.document_id,min(p.page_number) as page
    from causas.document_pages p join visible v on v.id=p.document_id
    where p.terms @@ query_terms group by p.document_id
  ), matches as (
    select v.*,h.page from visible v left join hits h on h.document_id=v.id
    where h.page is not null or v.id in (
      select d.id from causas.documents d
      where to_tsvector('pg_catalog.simple'::regconfig,causas.search_fold(d.title)) @@ query_terms
    )
  ), batch as (
    select * from matches order by (page is null),created_at desc,id limit 20 offset skip_count
  ), coverage as (
    select count(*) filter (where first_page.document_id is null) as pending,
      count(*) filter (where first_page.document_id is not null and not exists (
        select from causas.document_pages p where p.document_id=v.id and p.terms<>''::tsvector
      )) as unreadable
    from visible v left join causas.document_pages first_page
      on first_page.document_id=v.id and first_page.page_number=1
  )
  select jsonb_build_object('total',(select count(*) from matches),
    'pending',(select pending from coverage),'unreadable',(select unreadable from coverage),
    'results',coalesce(jsonb_agg(jsonb_build_object(
      'id',b.id,'caseId',b.case_id,'protocol',b.protocol,'caseTitle',b.case_title,
      'title',b.title,'extension',b.extension,'reserved',b.reserved,'category',b.category,
      'page',b.page,'snippet',substr(p.content,
        greatest(1,strpos(' '||causas.search_fold(p.content)||' ',anchor)-60),220)
    ) order by (b.page is null),b.created_at desc,b.id),'[]'::jsonb))
  into answer from batch b left join causas.document_pages p
    on p.document_id=b.id and p.page_number=b.page;
  return answer;
exception
  when invalid_text_representation or check_violation or not_null_violation or foreign_key_violation
    or numeric_value_out_of_range or unique_violation then return '{"error":"invalid"}';
end $$;

revoke all on function public.tribunal_busqueda(text,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.tribunal_busqueda(text,jsonb,uuid,uuid) to service_role;
