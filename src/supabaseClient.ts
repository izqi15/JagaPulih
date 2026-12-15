import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = 'https://shpoivcrxwsmmdwyszif.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_guv0p-T3c1lgpecJhAvQAA_I72igXI-';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
export const DEVICE_ID = 'esp32_pasien_01';