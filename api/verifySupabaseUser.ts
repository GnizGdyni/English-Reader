import { createClient } from '@supabase/supabase-js'

/**
 * Verify Supabase access token from Authorization: Bearer <jwt>.
 * Returns user id or null.
 */
export async function verifySupabaseAccessToken(
  authHeader: string | undefined,
  env: { url?: string; anonKey?: string },
): Promise<{ id: string } | null> {
  const raw = (authHeader ?? '').trim()
  const token = raw.replace(/^Bearer\s+/i, '').trim()
  if (!token) return null

  const url = env.url?.trim()
  const anonKey = env.anonKey?.trim()
  if (!url || !anonKey) return null

  try {
    const supabase = createClient(url, anonKey)
    const { data, error } = await supabase.auth.getUser(token)
    if (error || !data.user?.id) return null
    return { id: data.user.id }
  } catch {
    return null
  }
}
