import { createClient } from '@supabase/supabase-js';
import { env } from './config.js';
import { logError } from './discord.js';

// ---------- Database ----------
export const supabase =
  env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY
    ? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } })
    : null;
if (!supabase) console.warn('[db] Supabase not configured. Answers will only go to the log channel.');

// ---------- Sync: Discord members + Growi roster (feeds verification, campaign roles, GMV fallback) ----------
export const setSync = (key, value) => supabase.from('sync_state').upsert({ key, value, updated_at: new Date().toISOString() })
  .then(({ error }) => { if (error) logError('sync-state', error, { key }); }, (e) => logError('sync-state', e, { key }));
export const getSync = async (key) => (await supabase.from('sync_state').select('value, updated_at').eq('key', key).maybeSingle()).data;
export async function upsertRows(table, rows, onConflict) {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from(table).upsert(rows.slice(i, i + 500), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}
