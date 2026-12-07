// Public client configuration for the free Supabase project.
// The publishable/anon key is safe for frontend use; security is enforced by
// Row Level Security + security-definer RPC functions in supabase/schema.sql.
// Never put a service_role/secret key or database password in this file.
window.FBT_CONFIG = {
  SUPABASE_URL: "https://qslegouuomfvifbshfwo.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_GWXfIt0y5XeChnN5-WaZ5w_bUk6hx6x",
  // Web Push (VAPID) public key. Safe to publish. The matching private key
  // lives only in the send-push Edge Function secrets — never in this file.
  VAPID_PUBLIC_KEY: "BEPYKcLiUHxfGjzJo3QO7zud7G9ZRN2UtpYzEU0P3f1MqazvIXdQm6fV43At7_pSVAmfoH2KhhbNO5t8ayuXONY"
};
