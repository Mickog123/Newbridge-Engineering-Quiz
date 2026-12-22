/*
 * Configuration TEMPLATE. docs/config.js is a copy of this file: edit THAT one.
 *
 * Put your own Supabase project's values here (Supabase dashboard > Project Settings > API):
 *   url             the Project URL, e.g. https://abcdxyzabcdxyz.supabase.co
 *   publishableKey  the "publishable" key (sb_publishable_...) or the legacy "anon" public key
 *
 * These two values are designed to be public: every visitor's browser has to receive them. Security comes from
 * Row Level Security and the database functions in sql/. NEVER put a "secret" key or the "service_role" key here:
 * the app refuses to start if it detects one.
 *
 * Do not reuse any other project's URL or key (for example the Automation quiz): create a separate project.
 */
window.NB_CONFIG = { backend: 'supabase' };

window.NB_SUPABASE_CONFIG = {
  url: 'https://YOUR-PROJECT-REF.supabase.co',
  publishableKey: 'YOUR-PUBLISHABLE-KEY',
};
