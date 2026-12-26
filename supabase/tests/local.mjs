import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createHandler } from '../functions/agenda/api.mjs';

// Solo para pruebas. Se crea una base efímera, aislada de Supabase y Meta.
export async function makeFixture(origin, password = randomUUID()) {
  const db = new PGlite();
  const id = randomUUID();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key, user_id uuid references auth.users);
  `);
  await db.exec(await readFile(new URL('../migrations/20261217000100_tribunal_agenda.sql', import.meta.url), 'utf8'));
  // PGlite no instala pg_cron ni pg_net. Ejecutamos la misma función SQL y
  // capturamos aquí el cuerpo del POST en vez de enviarlo por la red.
  await db.exec(`
    create schema net;
    create schema cron;
    create table net.outbox (url text, body jsonb);
    create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int)
      returns void language sql as $$ insert into net.outbox values ($1,$3) $$;
    create function cron.schedule(text,text,text) returns int language sql as $$ select 1 $$;
  `);
  const cron = await readFile(new URL('../migrations/20261217000200_tribunal_cron.sql', import.meta.url), 'utf8');
  await db.exec(cron.replace(/^create extension .*;$/gm, ''));
  await db.exec(await readFile(new URL('../migrations/20261225220217_tribunal_horario_entrevistas.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/20261225221923_tribunal_preparacion_entrevista.sql', import.meta.url), 'utf8'));
  await db.exec("insert into agenda.settings(project_ref) values ('localdemolocaldemo00')");
  await db.query('insert into auth.users values($1)',[id]);
  await db.query('insert into agenda.admins values($1)',[id]);
  const sessions = new Map();
  const notices = [];
  const services = {
    demo: true, origins: [origin],
    async rpc(name, data) {
      const args = {
        tribunal_agenda: [data.op, data.data, data.actor, data.session_key],
        tribunal_claim: [data.ticket, data.immediate_id],
        tribunal_finish: [data.notice_id, data.outcome, data.provider]
      }[name];
      const sql = 'select public.' + name + '(' + args.map((_,i) => '$' + (i+1)).join(',') + ') as result';
      return db.transaction(async tx => {
        await tx.exec('set local role service_role');
        return (await tx.query(sql,args)).rows[0].result;
      });
    },
    auth: {
      async login(email, pass) {
        if (email !== 'admin@example.invalid' || pass !== password) return null;
        const token = randomUUID();
        const sessionId = randomUUID();
        await db.query('insert into auth.sessions values ($1,$2)', [sessionId,id]);
        const expiresAt = Date.now()+3600000;
        sessions.set(token, { id, sessionId, expiresAt });
        return { id, token, sessionId, expiresAt };
      },
      user(token) {
        const session = sessions.get(token);
        return session?.expiresAt > Date.now() ? session : null;
      },
      async logout(token) {
        await db.query('delete from auth.sessions where id=$1', [sessions.get(token)?.sessionId]);
        sessions.delete(token);
      }
    },
    async notify(job) {
      notices.push(job);
      return { outcome: 'simulated' };
    }
  };
  const handle = createHandler(services);
  async function tick(handler = handle) {
    await db.exec('select agenda.dispatch_due()');
    const calls = await db.query('delete from net.outbox returning url, body');
    for (const { url, body } of calls.rows) {
      const response = await handler(new Request(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      }));
      if (!response.ok) throw Error('Falló la simulación del envío programado');
    }
    return calls.rows;
  }
  return { db, id, notices, services, password, handle, tick };
}
