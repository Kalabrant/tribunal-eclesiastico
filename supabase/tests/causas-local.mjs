import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createHandler } from '../functions/causas/api.mjs';
import { createHandler as createAgenda } from '../functions/agenda/api.mjs';

// Los usuarios y los expedientes son inventados. Todo se pierde al salir.
export const demoPassword = 'Demo-Local-2027';
export const demoOrigin = 'http://127.0.0.1:8531';

export async function makeFixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text unique, email_confirmed_at timestamptz);
    create table auth.sessions(id uuid primary key, user_id uuid references auth.users,
      created_at timestamptz default clock_timestamp());
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,
      file_size_limit bigint,allowed_mime_types text[]);
  `);
  const migration = new URL('../migrations/20261226011539_tribunal_causas.sql', import.meta.url);
  await db.exec(await readFile(migration, 'utf8'));

  // PGlite no instala pg_cron. Capturamos la tarea para ejecutar el cierre
  // con las mismas instrucciones del servidor, solo en esta base efímera.
  await db.exec(`
    create schema cron;
    create table cron.job(jobid serial primary key, jobname text unique, schedule text, command text);
    create function cron.schedule(text,text,text) returns int language sql as $$
      insert into cron.job(jobname,schedule,command) values ($1,$2,$3) returning jobid
    $$;
  `);
  const tracking = new URL('../migrations/20261226173258_tribunal_seguimiento.sql', import.meta.url);
  await db.exec(await readFile(tracking, 'utf8'));
  const board = new URL('../migrations/20261227165328_tribunal_tablero.sql', import.meta.url);
  await db.exec(await readFile(board, 'utf8'));
  const files = new URL('../migrations/20261227170809_tribunal_expedientes.sql', import.meta.url);
  await db.exec(await readFile(files, 'utf8'));
  const search = new URL('../migrations/20261230171429_tribunal_busqueda.sql', import.meta.url);
  await db.exec(await readFile(search, 'utf8'));
  const agenda = new URL('../migrations/20261217000100_tribunal_agenda.sql', import.meta.url);
  const times = new URL('../migrations/20261225220217_tribunal_horario_entrevistas.sql', import.meta.url);
  const prep = new URL('../migrations/20261225221923_tribunal_preparacion_entrevista.sql', import.meta.url);
  const fumus = new URL('../migrations/20261230223239_tribunal_fumus.sql', import.meta.url);
  await db.exec(await readFile(agenda, 'utf8'));
  // Permitir una entrevista histórica de prueba incluso antes de la apertura
  // del 5 de enero de 2027. Conservar los días, horas y duración de cada turno.
  await db.exec((await readFile(times, 'utf8')).replace('2027-01-05 08:00:00','1900-01-01 08:00:00'));
  // La simulación solo ejecuta el cierre mensual. Los turnos se recrean en reset.
  await db.exec("delete from cron.job where jobname='tribunal_entrevistas'");
  await db.exec(await readFile(prep, 'utf8'));
  await db.exec(await readFile(fumus, 'utf8'));

  // El proveedor de identidad se simula, pero cada autorización usa el SQL del proyecto.
  const accounts = new Map();
  const sessions = new Map();
  const auth = {
    async create(email, password) {
      const key = email.toLowerCase();
      const id = randomUUID();
      const result = await db.query(`
        insert into auth.users values ($1,$2,clock_timestamp())
        on conflict (email) do nothing returning id
      `, [id,key]);
      if (!result.rows.length) return null;
      accounts.set(key, { id, password });
      return { id };
    },
    async login(email, password) {
      const account = accounts.get(email.toLowerCase());
      if (!account || account.password !== password) return null;
      const sessionId = randomUUID();
      const token = randomUUID();
      const expiresAt = Date.now() + 3600000;
      await db.query('insert into auth.sessions(id,user_id) values ($1,$2)', [sessionId,account.id]);
      const session = { id:account.id, sessionId, expiresAt };
      sessions.set(token, session);
      return { ...session, token };
    },
    user(token) {
      const session = sessions.get(token);
      return session?.expiresAt > Date.now() ? session : null;
    },
    async logout(token) {
      const session = sessions.get(token);
      if (session) await db.query('delete from auth.sessions where id=$1', [session.sessionId]);
      sessions.delete(token);
    }
  };
  // Archivos efímeros para el demo y las pruebas. No se usa un bucket real.
  const objects = new Map();
  const storage = {
    objects,
    async put(path,bytes,mime) {
      if (objects.has(path)) throw Error('La ruta de prueba ya existe');
      objects.set(path,{bytes:new Uint8Array(bytes).slice(),mime});
    },
    async get(path) {
      if (!objects.has(path)) throw Error('Archivo de prueba inexistente');
      return objects.get(path).bytes.slice();
    },
    async remove(path) {
      objects.delete(path);
    }
  };
  const services = {
    auth, storage, origins:[demoOrigin],
    async rpc(name, {op, data, actor, session_key}) {
      if (!['tribunal_causas','tribunal_seguimiento','tribunal_tablero','tribunal_expedientes',
        'tribunal_busqueda','tribunal_agenda','tribunal_fumus'].includes(name)) {
        throw Error('Operación no disponible en la prueba de causas');
      }
      return db.transaction(async tx => {
        await tx.exec('set local role service_role');
        const result = await tx.query('select public.' + name + '($1,$2,$3,$4) as result',
          [op, data, actor, session_key]);
        return result.rows[0].result;
      });
    }
  };

  const profiles = {};
  const appointments = {};
  async function reset() {
    accounts.clear();
    sessions.clear();
    objects.clear();
    await db.exec('truncate agenda.slots, causas.monthly_reports, causas.cases, causas.profiles, auth.sessions, auth.users cascade');
    for (const [key, name, role] of [
      ['coordinacion','Coordinación de prueba','coordinador'],
      ['notaria','Notaría de prueba','notaria'],
      ['vicario','Vicario de prueba','vicario'],
      ['asesora','Asesor A','asesor'],
      ['asesorb','Asesor B','asesor']
    ]) {
      const email = key + '@example.invalid';
      const {id} = await auth.create(email,demoPassword);
      const record = await db.query(`
        insert into causas.profiles(user_id,name,email,role) values ($1,$2,$3,$4) returning id
      `,[id,name,email,role]);
      profiles[key] = { id:record.rows[0].id, userId:id, name, role, email };
    }
    // Solo Coordinación conserva el permiso histórico. Notaría usa su rol activo.
    await db.query('insert into agenda.admins values ($1)',[profiles.coordinacion.userId]);
    const {rows} = await db.query(`
      with days as (
        select (now() at time zone 'America/Caracas')::date as today
      ), times as (
        select date_trunc('week',today)::date-6 as previous,
          greatest(date '2027-01-05', today+1+(8-extract(isodow from today)::int)%7) as upcoming
        from days
      ), examples(key,name,status,day,at_time,civil) as (
        select 'past','Elena Muestra','confirmed',previous,time '08:00','divorcio' from times union all
        select 'future','Carlos Ejemplo','confirmed',upcoming,time '08:00','tramite' from times union all
        select 'pending','Isabel Prueba','pending',upcoming,time '08:30','separacion' from times union all
        select 'cancelled','Gabriel Prueba','cancelled',upcoming,time '09:00','otra' from times union all
        select 'rejected','Marina Prueba','rejected',upcoming,time '09:30','otra' from times
      ), fixtures as (
        select *, (day+at_time) at time zone 'America/Caracas' as start_time from examples
      ), slots as (
        insert into agenda.slots(starts_at,ends_at)
        select start_time,start_time+interval '30 minutes' from fixtures
        returning id,starts_at
      ), requests as (
        insert into agenda.requests(request_key,slot_id,name,phone,consent,status,interview)
          select gen_random_uuid(),s.id,f.name,'+1202555010'||row_number() over(order by start_time),false,f.status,
            jsonb_build_object('email',f.key||'@example.invalid','topic','orientacion','marriage','catolico',
              'year','2012','place','maracaibo','civil',f.civil)
          from slots s join fixtures f on f.start_time=s.starts_at
          returning id,slot_id,name,phone,status,code,interview
      )
      select f.key,r.id,r.code,r.name,r.phone,r.status,r.interview,f.day::text as date,
        to_char(f.at_time,'HH24:MI') as start
      from requests r join slots s on s.id=r.slot_id join fixtures f on s.starts_at=f.start_time
    `);
    for (const {key,...appointment} of rows) appointments[key]=appointment;
    const coord = await auth.login(profiles.coordinacion.email, demoPassword);
    for (const [protocol,title,stage,advisorId] of [
      ['DEMO-001','Primera causa de prueba','citaciones',profiles.asesora.id],
      ['DEMO-002','Segunda causa de prueba','instruccion',profiles.asesorb.id],
      ['DEMO-003','Causa sin asignar','recibida',null]
    ]) {
      const result = await services.rpc('tribunal_causas', {
        op:'create', data:{ protocol,title,year:2025,stage,advisorId },
        actor:coord.id, session_key:coord.sessionId
      });
      if (!result.ok) throw Error('No se pudo preparar la causa ficticia ' + protocol);
    }
    await auth.logout(coord.token);
  }
  await reset();
  return { db, services, profiles, appointments, reset, handle:createHandler(services),
    agenda:createAgenda({...services,demo:true}) };
}
