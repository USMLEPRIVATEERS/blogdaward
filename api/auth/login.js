const { getSupabase } = require('../_lib/supabase');
const { createSessionToken, verifySessionToken, loadActiveUser, verifyAuth } = require('../_lib/auth');
const { createClient } = require('@supabase/supabase-js');
const { enforceLoginRateLimit } = require('../_lib/ratelimit');
const bcrypt = require('bcryptjs');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { action } = req.body;
    const supabase = getSupabase();

    // === LOGIN WITH CPF (all server-side) ===
    if (action === 'loginWithCPF') {
      const { cpf, password } = req.body;
      if (!cpf || !password) {
        return res.status(400).json({ data: null, error: { message: 'CPF e senha são obrigatórios' } });
      }

      const cleanCPF = cpf.replace(/\D/g, '');

      // SECURITY: throttle brute force / credential stuffing (by IP and CPF).
      const rl = enforceLoginRateLimit(req, cleanCPF);
      if (!rl.ok) {
        res.setHeader('Retry-After', String(rl.retryAfter));
        // Uniform wording so 429 doesn't reveal whether the CPF exists.
        return res.status(429).json({ data: null, error: { message: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' } });
      }

      // 1. Find user by CPF (server-side only, never exposed to frontend)
      const { data: user, error: userError } = await supabase
        .from('users')
        .select('*')
        .eq('cpf', cleanCPF)
        .single();

      if (userError || !user) {
        return res.status(200).json({ data: null, error: { message: 'CPF ou senha incorretos' } });
      }

      if (user.status === 'inactive') {
        return res.status(200).json({ data: null, error: { message: 'Conta inativa. Entre em contato com o administrador.' } });
      }

      let session = null;

      // 2. If user has Supabase Auth, sign in
      if (user.auth_id && user.email) {
        const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
          email: user.email,
          password: password
        });

        if (authError || !authData.user) {
          return res.status(200).json({ data: null, error: { message: 'CPF ou senha incorretos' } });
        }
        session = authData.session;
      } else {
        // 3. Verify password directly with bcryptjs (same library used to hash)
        // This avoids pgcrypto/bcryptjs compatibility issues and
        // bypasses any modified SQL functions in the database
        if (!user.password_hash) {
          return res.status(200).json({ data: null, error: { message: 'CPF ou senha incorretos' } });
        }

        let passwordValid = false;

        if (user.password_hash.startsWith('$2')) {
          // bcrypt hash - verify with bcryptjs
          passwordValid = await bcrypt.compare(password, user.password_hash);
        } else {
          // Legacy hash (base64) - keep backward compatibility
          const legacyHash = Buffer.from(password + '_ward_salt_2024').toString('base64');
          passwordValid = (user.password_hash === legacyHash || user.password_hash === password);
        }

        if (!passwordValid) {
          return res.status(200).json({ data: null, error: { message: 'CPF ou senha incorretos' } });
        }
      }

      // 4. Create ward session token (works for both auth and legacy users)
      const wardToken = createSessionToken(user.id, user.role);

      // 5. Return user data (strip sensitive fields)
      const { password_hash, ...safeUser } = user;

      return res.status(200).json({
        data: {
          user: safeUser,
          session: session,
          wardToken: wardToken
        },
        error: null
      });
    }

    // === LEGACY: signInWithPassword (keep for compatibility) ===
    if (action === 'signInWithPassword') {
      const { email, password } = req.body;

      // SECURITY: throttle brute force (by IP and email).
      const rl = enforceLoginRateLimit(req, email ? String(email).toLowerCase() : null);
      if (!rl.ok) {
        res.setHeader('Retry-After', String(rl.retryAfter));
        return res.status(429).json({ data: null, error: { message: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' } });
      }

      const { data, error } = await supabase.auth.signInWithPassword({ email, password });

      if (error) {
        return res.status(200).json({ data: null, error });
      }

      return res.status(200).json({
        data: { user: data.user, session: data.session },
        error: null
      });
    }

    // === REFRESH (sliding session) ===
    // Requires a ward token that is still valid (HMAC + age) in x-ward-token.
    // The user is re-read from the database: inactive or deleted accounts are
    // refused, and the new token carries the CURRENT role from the database.
    // Optionally renews the Supabase session from the refresh_token in the
    // body; the renewed session is only returned if it belongs to that user.
    if (action === 'refresh') {
      const current = verifySessionToken(req.headers['x-ward-token']);
      if (!current) {
        return res.status(401).json({ data: null, error: { message: 'Session expired' } });
      }
      const user = await loadActiveUser(current.uid);
      if (!user) {
        return res.status(401).json({ data: null, error: { message: 'Session expired' } });
      }

      const wardToken = createSessionToken(user.id, user.role);

      let session = null;
      const refreshToken = req.body.refresh_token;
      if (user.auth_id && typeof refreshToken === 'string' && refreshToken.length > 0 && refreshToken.length < 2048) {
        try {
          // Isolated client: never touch the shared server client's auth state.
          const authClient = createClient(
            process.env.SUPABASE_URL,
            process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
            { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
          );
          const { data, error } = await authClient.auth.refreshSession({ refresh_token: refreshToken });
          if (!error && data && data.session && data.session.user && data.session.user.id === user.auth_id) {
            session = data.session;
          }
        } catch (e) {
          session = null;
        }
      }

      return res.status(200).json({
        data: { wardToken: wardToken, session: session, role: user.role },
        error: null
      });
    }

    // === SIGN OUT ===
    if (action === 'signOut') {
      const { error } = await supabase.auth.signOut();
      return res.status(200).json({ data: null, error });
    }

    // === GET USER (requires auth) ===
    if (action === 'getUser') {
      const auth = await verifyAuth(req);
      if (!auth) {
        return res.status(200).json({ data: { user: null }, error: null });
      }
      const authToken = req.headers['x-supabase-auth'];
      if (authToken) {
        const authClient = getSupabase(authToken);
        const { data, error } = await authClient.auth.getUser();
        return res.status(200).json({ data, error });
      }
      return res.status(200).json({ data: { user: { id: auth.uid } }, error: null });
    }

    // === UPDATE USER (requires auth) ===
    if (action === 'updateUser') {
      const auth = await verifyAuth(req);
      if (!auth) {
        return res.status(401).json({ error: 'Not authenticated' });
      }
      const authToken = req.headers['x-supabase-auth'];
      if (!authToken) {
        return res.status(401).json({ error: 'Supabase auth required for updateUser' });
      }
      const authClient = getSupabase(authToken);
      const { data, error } = await authClient.auth.updateUser(req.body.userData);
      return res.status(200).json({ data, error });
    }

    return res.status(400).json({ error: 'Invalid action' });

  } catch (err) {
    console.error('Auth proxy error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
