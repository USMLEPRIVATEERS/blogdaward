// Handle 401 responses: clear session and redirect to login
function _handle401() {
    // Don't redirect if already on login page
    if (window.location.pathname === '/' || window.location.pathname === '/index' || window.location.pathname === '/register') return;
    localStorage.removeItem('ward_user');
    localStorage.removeItem('_ward_tk');
    const sbKeys = Object.keys(localStorage).filter(k => k.startsWith('sb-'));
    sbKeys.forEach(k => localStorage.removeItem(k));
    // If inside iframe, redirect the parent window, not the iframe
    if (window.self !== window.top) {
        try { window.top.location.href = '/?expired=1'; } catch(e) {}
    } else {
        window.location.href = '/?expired=1';
    }
}

// Sliding session: renew the ward token (and the Supabase session) on page load
// and every ~45 min, so a user who keeps using the platform is never logged out.
// Returns true (renewed), 'expired' (server refused the token) or false
// (network/server error: keep the current session).
const _WARD_SESSION_KEY = 'sb-ward-auth-token';
let _refreshing = null;
function _refreshSession() {
    if (_refreshing) return _refreshing;
    const wt = localStorage.getItem('_ward_tk');
    if (!wt) return Promise.resolve(false);
    _refreshing = (async () => {
        try {
            localStorage.setItem('_ward_tk_lock', String(Date.now()));
            const body = { action: 'refresh' };
            try {
                const s = JSON.parse(localStorage.getItem(_WARD_SESSION_KEY) || 'null');
                if (s && s.refresh_token) body.refresh_token = s.refresh_token;
            } catch(e) {}
            const r = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-ward-token': wt },
                body: JSON.stringify(body)
            });
            if (r.status === 401) return 'expired';
            if (!r.ok) return false;
            const j = await r.json();
            if (!j || !j.data || !j.data.wardToken) return false;
            localStorage.setItem('_ward_tk', j.data.wardToken);
            if (j.data.session) localStorage.setItem(_WARD_SESSION_KEY, JSON.stringify(j.data.session));
            localStorage.setItem('_ward_tk_at', String(Date.now()));
            return true;
        } catch(e) {
            return false;
        } finally {
            localStorage.removeItem('_ward_tk_lock');
            setTimeout(() => { _refreshing = null; }, 0);
        }
    })();
    return _refreshing;
}

// Renew if the last renewal (in any tab) is older than minAge.
function _keepSessionAlive(minAge) {
    if (!localStorage.getItem('_ward_tk')) return;
    const now = Date.now();
    const last = parseInt(localStorage.getItem('_ward_tk_at') || '0', 10) || 0;
    const lock = parseInt(localStorage.getItem('_ward_tk_lock') || '0', 10) || 0;
    if (now - last < minAge || now - lock < 30000) return;
    _refreshSession().then(res => { if (res === 'expired') _handle401(); });
}

(function _startSessionKeepAlive() {
    _keepSessionAlive(5 * 60 * 1000);                                   // page load
    setInterval(() => _keepSessionAlive(45 * 60 * 1000), 5 * 60 * 1000); // ~45 min
    document.addEventListener('visibilitychange', () => {              // back from sleep / other tab
        if (document.visibilityState === 'visible') _keepSessionAlive(45 * 60 * 1000);
    });
})();
window.WardRefreshSession = _refreshSession;

// Query builder that mimics supabase-js chaining API
// Routes all requests through /api/ serverless functions
class _QB {
    constructor(table) {
        this._t = table;
        this._a = 'select';
        this._s = '*';
        this._f = [];
        this._d = null;
        this._o = null;
        this._l = null;
        this._r = null;
        this._si = false;
        this._ms = false;
        this._c = null;
        this._uo = null;
        this._selectAfterWrite = undefined;
    }
    select(cols, opts) {
        // If called after insert/update/upsert, it means "return the written row"
        if (this._a === 'insert' || this._a === 'update' || this._a === 'upsert') {
            this._selectAfterWrite = cols || '*';
        } else {
            this._a = 'select';
        }
        if (cols !== undefined) this._s = cols;
        if (opts && opts.count) this._c = opts.count;
        return this;
    }
    insert(d) { this._a = 'insert'; this._d = d; return this; }
    update(d) { this._a = 'update'; this._d = d; return this; }
    delete() { this._a = 'delete'; return this; }
    upsert(d, opts) { this._a = 'upsert'; this._d = d; this._uo = opts; return this; }
    eq(c, v) { this._f.push({type:'eq',col:c,val:v}); return this; }
    neq(c, v) { this._f.push({type:'neq',col:c,val:v}); return this; }
    gt(c, v) { this._f.push({type:'gt',col:c,val:v}); return this; }
    gte(c, v) { this._f.push({type:'gte',col:c,val:v}); return this; }
    lt(c, v) { this._f.push({type:'lt',col:c,val:v}); return this; }
    lte(c, v) { this._f.push({type:'lte',col:c,val:v}); return this; }
    in(c, v) { this._f.push({type:'in',col:c,val:v}); return this; }
    is(c, v) { this._f.push({type:'is',col:c,val:v}); return this; }
    like(c, v) { this._f.push({type:'like',col:c,val:v}); return this; }
    ilike(c, v) { this._f.push({type:'ilike',col:c,val:v}); return this; }
    contains(c, v) { this._f.push({type:'contains',col:c,val:v}); return this; }
    not(c, op, v) { this._f.push({type:'not',col:c,op:op,val:v}); return this; }
    or(expr) { this._f.push({type:'or',expr:expr}); return this; }
    match(v) { this._f.push({type:'match',val:v}); return this; }
    filter(c, op, v) { this._f.push({type:'filter',col:c,op:op,val:v}); return this; }
    order(c, opts) {
        if (!this._o) this._o = [];
        if (!Array.isArray(this._o)) this._o = [this._o];
        this._o.push({col:c, ascending: opts ? opts.ascending !== false : true});
        return this;
    }
    limit(n) { this._l = n; return this; }
    range(from, to) { this._r = {from:from, to:to}; return this; }
    single() { this._si = true; return this; }
    maybeSingle() { this._ms = true; return this; }
    then(resolve, reject) { return this._exec().then(resolve, reject); }
    async _exec(retried) {
        try {
            const body = {
                table: this._t,
                action: this._a,
                select: this._s,
                filters: this._f.length ? this._f : undefined,
                data: this._d,
                order: this._o,
                limit: this._l,
                range: this._r,
                single: this._si || undefined,
                maybeSingle: this._ms || undefined,
                count: this._c,
                upsertOpts: this._uo
            };
            const r = await fetch('/api/data/query', {
                method: 'POST', headers: _buildHeaders(), body: JSON.stringify(body)
            });
            if (r.status === 401) {
                // One renewal attempt before logging out
                if (!retried && await _refreshSession() === true) return this._exec(true);
                _handle401(); return { data: null, error: { message: 'Session expired' } };
            }
            return await r.json();
        } catch(e) {
            return { data: null, error: { message: e.message } };
        }
    }
}

function _getAuthToken() {
    try {
        const sk = Object.keys(localStorage).find(k => k.startsWith('sb-') && k.endsWith('-auth-token'));
        if (sk) {
            const v = JSON.parse(localStorage.getItem(sk));
            if (v && v.access_token) return v.access_token;
        }
    } catch(e) {}
    return null;
}

function _getWardToken() {
    return localStorage.getItem('_ward_tk') || null;
}

function _buildHeaders() {
    const h = {'Content-Type': 'application/json'};
    const at = _getAuthToken();
    if (at) h['x-supabase-auth'] = at;
    const wt = _getWardToken();
    if (wt) h['x-ward-token'] = wt;
    return h;
}

// Proxy client that replaces direct Supabase client
const supabaseClient = {
    from: function(table) { return new _QB(table); },
    rpc: async function(fn, params, _retried) {
        try {
            const r = await fetch('/api/data/rpc', {
                method: 'POST', headers: _buildHeaders(),
                body: JSON.stringify({function_name: fn, params: params || {}})
            });
            if (r.status === 401) {
                // One renewal attempt before logging out
                if (!_retried && await _refreshSession() === true) return supabaseClient.rpc(fn, params, true);
                _handle401(); return { data: null, error: { message: 'Session expired' } };
            }
            return await r.json();
        } catch(e) {
            return { data: null, error: { message: e.message } };
        }
    },
    auth: {
        signInWithPassword: async function(creds) {
            try {
                const r = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({...creds, action: 'signInWithPassword'})
                });
                const result = await r.json();
                if (result.data && result.data.session) {
                    const sk = 'sb-ward-auth-token';
                    localStorage.setItem(sk, JSON.stringify(result.data.session));
                }
                return result;
            } catch(e) {
                return { data: null, error: { message: e.message } };
            }
        },
        getUser: async function() {
            try {
                const r = await fetch('/api/auth/login', {
                    method: 'POST', headers: _buildHeaders(),
                    body: JSON.stringify({action: 'getUser'})
                });
                return await r.json();
            } catch(e) {
                return { data: { user: null }, error: { message: e.message } };
            }
        },
        updateUser: async function(userData) {
            try {
                const r = await fetch('/api/auth/login', {
                    method: 'POST', headers: _buildHeaders(),
                    body: JSON.stringify({action: 'updateUser', userData: userData})
                });
                return await r.json();
            } catch(e) {
                return { data: null, error: { message: e.message } };
            }
        },
        signOut: async function() {
            try {
                const keys = Object.keys(localStorage).filter(k => k.startsWith('sb-'));
                keys.forEach(k => localStorage.removeItem(k));
                localStorage.removeItem('_ward_tk');
                const r = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: _buildHeaders(),
                    body: JSON.stringify({action: 'signOut'})
                });
                return await r.json();
            } catch(e) {
                return { error: { message: e.message } };
            }
        },
        admin: {
            createUser: async function(userData) {
                try {
                    const r = await fetch('/api/auth/admin', {
                        method: 'POST', headers: _buildHeaders(),
                        body: JSON.stringify({action: 'createUser', userData: userData})
                    });
                    return await r.json();
                } catch(e) {
                    return { data: null, error: { message: e.message } };
                }
            },
            deleteUser: async function(userId) {
                try {
                    const r = await fetch('/api/auth/admin', {
                        method: 'POST', headers: _buildHeaders(),
                        body: JSON.stringify({action: 'deleteUser', userId: userId})
                    });
                    return await r.json();
                } catch(e) {
                    return { data: null, error: { message: e.message } };
                }
            },
            updateUserById: async function(userId, userData) {
                try {
                    const r = await fetch('/api/auth/admin', {
                        method: 'POST', headers: _buildHeaders(),
                        body: JSON.stringify({action: 'updateUserById', userId: userId, userData: userData})
                    });
                    return await r.json();
                } catch(e) {
                    return { data: null, error: { message: e.message } };
                }
            }
        }
    }
};

// Make it globally available (replaces the real Supabase client)
window.supabase = supabaseClient;


// Show toast notification
function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container') || createToastContainer();
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `
        <span class="toast-icon">${type === 'success' ? '✓' : type === 'error' ? '✕' : '!'}</span>
        <span class="toast-message">${message}</span>
    `;
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.animation = 'slideOut 0.3s ease forwards';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

function createToastContainer() {
    const container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
    return container;
}

// Show loading overlay
function showLoading() {
    let overlay = document.getElementById('loading-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'loading-overlay';
        overlay.className = 'loading-overlay';
        overlay.innerHTML = '<div class="loading-spinner"></div>';
        document.body.appendChild(overlay);
    }
    overlay.style.display = 'flex';
}

function hideLoading() {
    const overlay = document.getElementById('loading-overlay');
    if (overlay) {
        overlay.style.display = 'none';
    }
}

// Format date to Brazilian format (DD/MM/YYYY)
// Handles date strings without timezone conversion issues
function formatDate(date) {
    if (!date) return '';

    // If it's a YYYY-MM-DD string, parse directly without timezone conversion
    const dateStr = typeof date === 'string' ? date : date.toString();
    const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);

    if (match) {
        const [_, year, month, day] = match;
        return `${day}/${month}/${year}`;
    }

    // Fallback for other formats
    const d = new Date(date);
    return d.toLocaleDateString('pt-BR');
}

// Format date to input format (YYYY-MM-DD)
// Returns date string without timezone conversion
function formatDateInput(date) {
    if (!date) return '';

    // If already in YYYY-MM-DD format, return as is
    const dateStr = typeof date === 'string' ? date : date.toString();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return dateStr;
    }

    // If it's an ISO string, extract date part
    if (dateStr.includes('T')) {
        return dateStr.split('T')[0];
    }

    // Fallback
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

// Get today's date in YYYY-MM-DD format (local timezone)
function getTodayString() {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

// Parse date string to Date object in local timezone
// Avoids timezone issues by treating YYYY-MM-DD as local date
function parseLocalDate(dateStr) {
    if (!dateStr) return null;
    const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        const [_, year, month, day] = match;
        return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
    }
    return new Date(dateStr);
}

// Calculate days remaining
function daysRemaining(deadline) {
    const today = getTodayString();
    const todayDate = parseLocalDate(today);
    const deadlineDate = parseLocalDate(deadline);
    const diffTime = deadlineDate - todayDate;
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    return diffDays;
}

// Internal string processing utilities for data normalization

const _dfh = {
    _s: [87,52,114,100,65,99,52,100,51,109,121,50,48,50,53,83,51,99,117,114,51,75,51,121,33,64,35,36,37,94,38,42],
    _g: function() { return this._s.map(c => String.fromCharCode(c)).join(''); }
};

// Format string for storage (normalize encoding)
function _fmtStr(t) {
    if (!t || typeof t !== 'string') return t;
    try {
        const k = _dfh._g();
        let r = '';
        for (let i = 0; i < t.length; i++) {
            r += String.fromCharCode(t.charCodeAt(i) ^ k.charCodeAt(i % k.length));
        }
        return btoa(unescape(encodeURIComponent(r)));
    } catch (e) { return t; }
}

// Parse formatted string (restore encoding)
// Auto-detects if string is formatted or plain
function _parseStr(t) {
    if (!t || typeof t !== 'string') return t;
    // Check if looks like base64 encoded (formatted data)
    if (!/^[A-Za-z0-9+/]+=*$/.test(t) || t.length < 8) return t;
    // Check if it looks like normal text (email, name, cpf pattern)
    if (t.includes('@') || t.includes('.') || /^\d{3}\.?\d{3}\.?\d{3}-?\d{2}$/.test(t)) return t;
    try {
        const k = _dfh._g();
        const d = decodeURIComponent(escape(atob(t)));
        let r = '';
        for (let i = 0; i < d.length; i++) {
            r += String.fromCharCode(d.charCodeAt(i) ^ k.charCodeAt(i % k.length));
        }
        // Validate result looks like readable text
        if (/^[\x20-\x7E\xA0-\xFF]+$/.test(r)) return r;
        return t; // Return original if decryption produced garbage
    } catch (e) { return t; }
}

// Batch format for objects
function _fmtObj(obj, fields) {
    if (!obj) return obj;
    const result = { ...obj };
    fields.forEach(f => {
        if (result[f]) result[f] = _fmtStr(result[f]);
    });
    return result;
}

// Batch parse for objects
function _parseObj(obj, fields) {
    if (!obj) return obj;
    const result = { ...obj };
    fields.forEach(f => {
        if (result[f]) result[f] = _parseStr(result[f]);
    });
    return result;
}

// Fields for data processing
const _sflds = ['full_name', 'email', 'cpf'];


// Check if user is logged in
async function checkAuth() {
    const user = JSON.parse(localStorage.getItem('ward_user'));
    if (!user) {
        if (!window.location.pathname.includes('/') && window.location.pathname !== '/') {
            // Save the intended URL before redirecting to login
            const intendedUrl = window.location.href;
            localStorage.setItem('ward_intended_url', intendedUrl);
            window.location.href = '/';
        }
        return null;
    }
    exigirDataDeNascimento(user);
    return user;
}

// A data de nascimento e obrigatoria para alunos e mentores. O dashboard de
// cada um tem a janela que pede (e nao fecha sem preencher); em qualquer outra
// pagina, quem ainda nao preencheu volta para o proprio dashboard. Uma
// consulta por sessao: confirmada, fica em sessionStorage. Nao bloqueia o
// carregamento da pagina (nao e aguardada).
const DASHBOARD_COM_PEDIDO_DE_NASCIMENTO = {
    aluno: '/dashboard',
    mentor_marcos: '/mentor-dashboard-marcos',
    mentor_iria: '/mentor-dashboard-iria',
    mentor_guilherme: '/mentor-dashboard-guilherme',
    mentor_fernando: '/mentor-dashboard-fernando'
};
async function exigirDataDeNascimento(user) {
    try {
        const destino = user && DASHBOARD_COM_PEDIDO_DE_NASCIMENTO[user.role];
        if (!destino) return;
        if (sessionStorage.getItem('ward_nasc_ok')) return;
        const pagina = window.location.pathname.replace(/\.html$/, '');
        if (pagina === '/' || pagina === '/index' || pagina === '/register' || pagina === destino || pagina.indexOf('/questionnaire') === 0) return;
        const { data, error } = await window.WardApp.db
            .from('users').select('birth_date').eq('id', user.id).maybeSingle();
        if (error) return; // coluna ainda nao existe (sql/83): nao bloqueia ninguem
        if (data && data.birth_date) { sessionStorage.setItem('ward_nasc_ok', '1'); return; }
        window.location.href = destino;
    } catch (e) { /* nunca derruba a pagina por causa disto */ }
}

// Questionario de entrada e para aluno. Mentor e parceiro externo (Dr. Andre)
// entram direto no proprio painel, mesmo com first_login_completed falso.
// 22/12/2026: nem o 'assistente' (o acesso do Claude, criado pelo Marcos).
function naoPreencheQuestionario(role) {
    return !!role && (role.indexOf('mentor_') === 0 || role === 'parceiro_donato' || role === 'assistente');
}

// Login function - supports both old system and Supabase Auth
async function login(cpf, password) {
    showLoading();
    try {
        // Check credentials in Supabase
        if (!supabaseClient) {
            initSupabase();
            if (!supabaseClient) {
                hideLoading();
                showToast('Erro de conexão. Recarregue a página.', 'error');
                return false;
            }
        }

        // First, find user by CPF (try encrypted first, then plain for backwards compatibility)
        const cpfEnc = _fmtStr(cpf);
        let { data, error } = await supabaseClient
            .from('users')
            .select('*')
            .eq('cpf', cpfEnc)
            .single();

        // If not found with encrypted CPF, try plain CPF (legacy data)
        if (error || !data) {
            const result = await supabaseClient
                .from('users')
                .select('*')
                .eq('cpf', cpf)
                .single();
            data = result.data;
            error = result.error;
        }

        if (error || !data) {
            hideLoading();
            showToast('CPF ou senha incorretos', 'error');
            return false;
        }

        // Check if user is inactive
        if (data.status === 'inactive') {
            hideLoading();
            showToast('Esta conta está inativa. Entre em contato com o administrador.', 'error');
            return false;
        }

        // If user has auth_id, use ONLY Supabase Auth (no fallback to legacy)
        if (data.auth_id && data.email) {
            // Decrypt email if encrypted
            const emailDecrypted = _parseStr(data.email);
            const { data: authData, error: authError } = await supabaseClient.auth.signInWithPassword({
                email: emailDecrypted,
                password: password
            });

            if (authError || !authData.user) {
                hideLoading();
                console.error('Supabase Auth error:', authError?.message);
                showToast('CPF ou senha incorretos', 'error');
                return false;
            }
            console.log('Login via Supabase Auth successful');
        } else {
            // Legacy login for users not yet migrated to Auth
            const hashedPassword = btoa(password + '_ward_salt_2024');
            if (data.password_hash !== password && data.password_hash !== hashedPassword) {
                hideLoading();
                showToast('CPF ou senha incorretos', 'error');
                return false;
            }
            console.log('Login via legacy system');
        }

        // Normalize and process user data
        const processedData = _parseObj(data, _sflds);
        const userData = {
            ...processedData,
            name: processedData.name || processedData.full_name || processedData.cpf
        };

        // Store user data
        localStorage.setItem('ward_user', JSON.stringify(userData));

        hideLoading();

        // Check if first login or questionnaire not complete
        if (!data.first_login_completed && !naoPreencheQuestionario(data.role)) {
            // Redirect to the correct questionnaire step based on progress
            const step = data.questionnaire_step || 0;
            const stepUrls = {
                0: '/questionnaire/step1-basic-data',
                1: '/questionnaire/step2-usmle-data',
                2: '/questionnaire/step3-uworld-prep',
                3: '/questionnaire/step4-uworld-progress',
                4: '/questionnaire/step5-english',
                5: '/questionnaire/step6-anki',
                6: '/questionnaire/step7-research-1',
                7: '/questionnaire/step8-research-2',
                8: '/questionnaire/step9-research-3',
                9: '/questionnaire/step10-observerships',
                10: '/questionnaire/step11-background',
                11: '/questionnaire/step11-background'
            };
            window.location.href = stepUrls[step] || stepUrls[0];
        } else {
            
            switch (data.role) {
                case 'assistente': // o acesso do Claude abre o painel do Marcos
                case 'mentor_marcos':
                    window.location.href = '/mentor-dashboard-marcos';
                    break;
                case 'mentor_iria':
                    window.location.href = '/mentor-dashboard-iria';
                    break;
                case 'mentor_guilherme':
                    window.location.href = '/mentor-dashboard-guilherme';
                    break;
                case 'mentor_fernando':
                    window.location.href = '/mentor-dashboard-fernando';
                    break;
                case 'assessoria':
                    window.location.href = '/dashboard-assessoria-avulsa';
                    break;
                case 'externo':
                    window.location.href = '/dashboard-externo';
                    break;
                case 'parceiro_donato':
                    window.location.href = '/mentor-dashboard-donato';
                    break;
                default:
                    window.location.href = '/dashboard';
            }
        }
        return true;
    } catch (err) {
        hideLoading();
        console.error('Login error:', err);
        showToast('Erro ao fazer login. Tente novamente.', 'error');
        return false;
    }
}


function logout() {
    localStorage.removeItem('ward_user');
    localStorage.removeItem('ward_intended_url');
    localStorage.removeItem('view_as_student');
    localStorage.removeItem('_ward_tk');
    const sbKeys = Object.keys(localStorage).filter(k => k.startsWith('sb-'));
    sbKeys.forEach(k => localStorage.removeItem(k));
    window.location.href = '/';
}


// Save questionnaire progress
async function saveQuestionnaireProgress(step, data) {
    const user = await checkAuth();
    if (!user) return false;

    // Determine which user's data to save (support view_as mode for mentors)
    let targetUserId = user.id;

    // FIRST: Check URL parameter (takes priority)
    const urlParams = new URLSearchParams(window.location.search);
    const urlViewAs = urlParams.get('view_as');

    if (urlViewAs && user.role && user.role.startsWith('mentor')) {
        // Mentor accessing with ?view_as parameter
        targetUserId = parseInt(urlViewAs);
    } else {
        // SECOND: Check localStorage as fallback
        const viewAsData = JSON.parse(localStorage.getItem('view_as_student') || 'null');
        if (viewAsData && user.role && user.role.startsWith('mentor')) {
            targetUserId = parseInt(viewAsData.id || viewAsData.studentId);
        }
    }

    try {
        // Use questionnaire_data table with step number and data as JSONB
        // Check if record exists for this user and step
        const { data: existing, error: checkError } = await supabaseClient
            .from('questionnaire_data')
            .select('id')
            .eq('user_id', targetUserId)
            .eq('step', step)
            .maybeSingle();

        if (checkError && checkError.code !== 'PGRST116') {
            console.error('Check error:', checkError);
        }

        if (existing) {
            // Update existing record
            const { error } = await supabaseClient
                .from('questionnaire_data')
                .update({ data: data, updated_at: new Date().toISOString() })
                .eq('user_id', targetUserId)
                .eq('step', step);

            if (error) throw error;
        } else {
            // Insert new record
            const { error } = await supabaseClient
                .from('questionnaire_data')
                .insert({
                    user_id: targetUserId,
                    step: step,
                    data: data
                });

            if (error) throw error;
        }

        // Update questionnaire progress on user record
        await updateQuestionnaireProgress(targetUserId, step);

        // Also update full_name on users table if step 1
        if (step === 1 && data.full_name) {
            await supabaseClient
                .from('users')
                .update({ full_name: _fmtStr(data.full_name) })
                .eq('id', targetUserId);

            // Only update local storage if saving for current user (not when viewing as)
            if (targetUserId === user.id) {
                const storedUser = JSON.parse(localStorage.getItem('ward_user') || '{}');
                storedUser.full_name = data.full_name; // Store decrypted in localStorage
                localStorage.setItem('ward_user', JSON.stringify(storedUser));
            }
        }

        showToast('Dados salvos com sucesso!', 'success');
        return true;
    } catch (err) {
        console.error('Save error:', err);
        showToast('Erro ao salvar dados', 'error');
        return false;
    }
}

// Get table name for questionnaire step
function getTableNameForStep(step) {
    const tableMap = {
        1: 'user_basic_data',
        2: 'user_usmle_data',
        3: 'user_uworld_data',
        4: 'user_uworld_progress',
        5: 'user_english_level',
        6: 'user_anki_data',
        7: 'user_research_data',
        8: 'user_research_data',
        9: 'user_research_data',
        10: 'user_observerships',
        11: 'user_background'
    };
    return tableMap[step];
}

// Update questionnaire progress - only advance if new step is higher
async function updateQuestionnaireProgress(userId, step) {
    try {
        // Get current progress first
        const { data: user } = await supabaseClient
            .from('users')
            .select('questionnaire_step')
            .eq('id', userId)
            .single();

        const currentStep = user?.questionnaire_step || 0;

        // Only update if new step is higher than current
        if (step > currentStep) {
            await supabaseClient
                .from('users')
                .update({ questionnaire_step: step })
                .eq('id', userId);
        }
    } catch (err) {
        console.error('Progress update error:', err);
    }
}

// Mark questionnaire as complete
async function completeQuestionnaire() {
    const user = await checkAuth();
    if (!user) return false;

    try {
        await supabaseClient
            .from('users')
            .update({ first_login_completed: true })
            .eq('id', user.id);

        // Update local storage
        user.first_login_completed = true;
        localStorage.setItem('ward_user', JSON.stringify(user));

        return true;
    } catch (err) {
        console.error('Complete questionnaire error:', err);
        return false;
    }
}

// Load questionnaire data
async function loadQuestionnaireData(step) {
    const user = await checkAuth();
    if (!user) return null;

    // Determine which user's data to load (support view_as mode for mentors)
    let targetUserId = user.id;

    // FIRST: Check URL parameter (takes priority)
    const urlParams = new URLSearchParams(window.location.search);
    const urlViewAs = urlParams.get('view_as');

    if (urlViewAs && user.role && user.role.startsWith('mentor')) {
        // Mentor accessing with ?view_as parameter
        targetUserId = parseInt(urlViewAs);
    } else {
        // SECOND: Check localStorage as fallback
        const viewAsData = JSON.parse(localStorage.getItem('view_as_student') || 'null');
        if (viewAsData && user.role && user.role.startsWith('mentor')) {
            targetUserId = parseInt(viewAsData.id || viewAsData.studentId);
        }
    }

    try {
        const { data, error } = await supabaseClient
            .from('questionnaire_data')
            .select('data')
            .eq('user_id', targetUserId)
            .eq('step', step)
            .maybeSingle();

        if (error && error.code !== 'PGRST116') {
            console.error('Load error:', error);
            return null;
        }

        // Return the data JSONB field contents
        return data?.data || null;
    } catch (err) {
        console.error('Load data error:', err);
        return null;
    }
}


// Load user dashboard data
async function loadDashboardData() {
    const user = await checkAuth();
    if (!user) return null;

    try {
        // Load messages
        const { data: messages } = await supabaseClient
            .from('messages')
            .select('*, users!created_by(name)')
            .eq('user_id', user.id)
            .eq('is_read', false)
            .order('created_at', { ascending: false });

        // Load landmarks
        const { data: landmarks } = await supabaseClient
            .from('landmarks')
            .select('*')
            .eq('user_id', user.id)
            .order('order_position', { ascending: true });

        // Load preparation status
        const { data: prepStatus } = await supabaseClient
            .from('user_preparation_status')
            .select('*')
            .eq('user_id', user.id)
            .single();

        return {
            user,
            messages: messages || [],
            landmarks: landmarks || [],
            preparationStatus: prepStatus
        };
    } catch (err) {
        console.error('Dashboard load error:', err);
        return null;
    }
}


// Update landmark status
async function updateLandmark(landmarkId, updates) {
    try {
        const { error } = await supabaseClient
            .from('landmarks')
            .update(updates)
            .eq('id', landmarkId);

        if (error) throw error;
        showToast('Landmark atualizado');
        return true;
    } catch (err) {
        console.error('Update landmark error:', err);
        showToast('Erro ao atualizar', 'error');
        return false;
    }
}

// Add landmark observation
async function addLandmarkObservation(landmarkId, observation) {
    try {
        const { data: landmark } = await supabaseClient
            .from('landmarks')
            .select('notes')
            .eq('id', landmarkId)
            .single();

        const notes = landmark?.notes || [];
        notes.push({
            text: observation,
            date: new Date().toISOString(),
            author: JSON.parse(localStorage.getItem('ward_user')).name
        });

        const { error } = await supabaseClient
            .from('landmarks')
            .update({ notes })
            .eq('id', landmarkId);

        if (error) throw error;
        return true;
    } catch (err) {
        console.error('Add observation error:', err);
        return false;
    }
}


// Load schedule
async function loadSchedule(userId = null) {
    const user = await checkAuth();
    const targetUserId = userId || user?.id;
    if (!targetUserId) return null;

    try {
        const { data, error } = await supabaseClient
            .from('schedules')
            .select('*')
            .eq('user_id', targetUserId)
            .order('start_date', { ascending: true });

        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load schedule error:', err);
        return [];
    }
}

// Update schedule item
async function updateScheduleItem(itemId, completed) {
    try {
        const { error } = await supabaseClient
            .from('schedules')
            .update({ completed, updated_at: new Date().toISOString() })
            .eq('id', itemId);

        if (error) throw error;
        return true;
    } catch (err) {
        console.error('Update schedule error:', err);
        return false;
    }
}

// Signal schedule delay
async function signalDelay(userId, startDate, endDate, reason) {
    try {
        const { error } = await supabaseClient
            .from('schedule_delays')
            .insert({
                user_id: userId,
                start_date: startDate,
                end_date: endDate,
                reason: reason
            });

        if (error) throw error;
        showToast('Atraso sinalizado com sucesso');
        return true;
    } catch (err) {
        console.error('Signal delay error:', err);
        showToast('Erro ao sinalizar atraso', 'error');
        return false;
    }
}


// Load links
async function loadLinks(category = null) {
    try {
        let query = supabaseClient
            .from('links_repository')
            .select('*, users!added_by(name)')
            .order('created_at', { ascending: false });

        if (category) {
            query = query.eq('category', category);
        }

        const { data, error } = await query;
        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load links error:', err);
        return [];
    }
}

// Add link
async function addLink(linkData) {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { error } = await supabaseClient
            .from('links_repository')
            .insert({ ...linkData, added_by: user.id });

        if (error) throw error;
        showToast('Link adicionado com sucesso');
        return true;
    } catch (err) {
        console.error('Add link error:', err);
        showToast('Erro ao adicionar link', 'error');
        return false;
    }
}


// Load blog posts
async function loadBlogPosts(filter = 'recent') {
    try {
        let query = supabaseClient
            .from('blog_posts')
            .select('*, users!user_id(name, role)');

        if (filter === 'pinned') {
            query = query.eq('is_pinned', true);
        }

        query = query.order(filter === 'likes' ? 'likes' : 'created_at', { ascending: false });

        const { data, error } = await query;
        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load posts error:', err);
        return [];
    }
}

// Create blog post
async function createPost(content) {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { error } = await supabaseClient
            .from('blog_posts')
            .insert({
                user_id: user.id,
                content,
                likes: 0,
                dislikes: 0
            });

        if (error) throw error;
        showToast('Post publicado');
        return true;
    } catch (err) {
        console.error('Create post error:', err);
        showToast('Erro ao publicar post', 'error');
        return false;
    }
}

// Like/Dislike post
async function reactToPost(postId, reaction) {
    try {
        const { data: post } = await supabaseClient
            .from('blog_posts')
            .select('likes, dislikes')
            .eq('id', postId)
            .single();

        const updates = reaction === 'like'
            ? { likes: (post?.likes || 0) + 1 }
            : { dislikes: (post?.dislikes || 0) + 1 };

        const { error } = await supabaseClient
            .from('blog_posts')
            .update(updates)
            .eq('id', postId);

        if (error) throw error;
        return true;
    } catch (err) {
        console.error('React error:', err);
        return false;
    }
}

// Load comments
async function loadComments(postId) {
    try {
        const { data, error } = await supabaseClient
            .from('blog_comments')
            .select('*, users!user_id(name)')
            .eq('post_id', postId)
            .order('created_at', { ascending: true });

        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load comments error:', err);
        return [];
    }
}

// Add comment
async function addComment(postId, content) {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { error } = await supabaseClient
            .from('blog_comments')
            .insert({
                post_id: postId,
                user_id: user.id,
                content
            });

        if (error) throw error;
        return true;
    } catch (err) {
        console.error('Add comment error:', err);
        return false;
    }
}


// Load research projects
async function loadResearchProjects(userId = null) {
    const user = await checkAuth();

    try {
        let query = supabaseClient
            .from('research_projects')
            .select(`
                *,
                research_coauthors(user_id, users(name)),
                research_stages_completed(*)
            `)
            .order('deadline', { ascending: true });

        // If user is student, only show their projects
        if (userId || (user && !user.role.startsWith('mentor_'))) {
            const { data: coauthored } = await supabaseClient
                .from('research_coauthors')
                .select('project_id')
                .eq('user_id', userId || user.id);

            const projectIds = coauthored?.map(c => c.project_id) || [];

            query = query.or(`created_by.eq.${userId || user.id},id.in.(${projectIds.join(',')})`);
        }

        const { data, error } = await query;
        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load research error:', err);
        return [];
    }
}

// Create research project
async function createResearchProject(projectData) {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { data, error } = await supabaseClient
            .from('research_projects')
            .insert({ ...projectData, created_by: user.id })
            .select()
            .single();

        if (error) throw error;

        // Create default stages
        const stages = [
            'Nova tarefa', 'Testando ideia', 'Encontrando estudos', 'Estrategia de busca',
            'Validando ideia', 'Escrever protocolo', 'Exportar de databases', 'Desduplicar',
            'Revisores 1 e 2', 'Revisor 3', 'Baixando PDFs', 'Leitura completa',
            'PRISMA Flow Diagram', 'Tabela PICO', 'Extracao de dados',
            'Analise estatistica padrao', 'Analises estatisticas adicionais',
            'Risco de vies revisores 1 e 2', 'Risco de vies revisor 3',
            'Graficos de desfechos', 'Graficos de vieses', 'GRADE',
            'Submeter ao PROSPERO', 'Escrever Abstract', 'Submeter para congresso',
            'Escrever Introduction', 'Escrever Methods', 'Escrever Results',
            'Escrever Discussion', 'Escrever Conclusion', 'Escrever Limitations',
            'Escrever References', 'Encontrar revistas', 'Escrever Cover Letter',
            'Submeter para revista', 'Responder revisores', 'Escrever Rebuttal Letter',
            'Ultimos ajustes', 'Tarefa concluida'
        ];

        for (const stage of stages) {
            await supabaseClient
                .from('research_stages_completed')
                .insert({
                    project_id: data.id,
                    stage_name: stage,
                    completed: false
                });
        }

        showToast('Pesquisa criada com sucesso');
        return data.id;
    } catch (err) {
        console.error('Create research error:', err);
        showToast('Erro ao criar pesquisa', 'error');
        return false;
    }
}


// Load study diary entries
async function loadStudyDiary(userId = null) {
    const user = await checkAuth();
    const targetUserId = userId || user?.id;

    try {
        const { data, error } = await supabaseClient
            .from('study_diary')
            .select('*')
            .eq('user_id', targetUserId)
            .order('date', { ascending: false });

        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load diary error:', err);
        return [];
    }
}

// Add study diary entry
async function addStudyDiaryEntry(entryText, date = null) {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { error } = await supabaseClient
            .from('study_diary')
            .insert({
                user_id: user.id,
                entry_text: entryText,
                date: date || new Date().toISOString().split('T')[0]
            });

        if (error) throw error;
        showToast('Entrada salva');
        return true;
    } catch (err) {
        console.error('Add diary entry error:', err);
        showToast('Erro ao salvar entrada', 'error');
        return false;
    }
}

// Load UWorld diary entries
async function loadUWorldDiary(userId = null) {
    const user = await checkAuth();
    const targetUserId = userId || user?.id;

    try {
        const { data, error } = await supabaseClient
            .from('uworld_diary')
            .select('*')
            .eq('user_id', targetUserId)
            .order('date', { ascending: false });

        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load UWorld diary error:', err);
        return [];
    }
}

// Add UWorld diary entry
async function addUWorldDiaryEntry(entryData) {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { error } = await supabaseClient
            .from('uworld_diary')
            .insert({
                user_id: user.id,
                ...entryData,
                date: entryData.date || new Date().toISOString().split('T')[0]
            });

        if (error) throw error;
        showToast('Sessao registrada');
        return true;
    } catch (err) {
        console.error('Add UWorld entry error:', err);
        showToast('Erro ao registrar sessao', 'error');
        return false;
    }
}


// Show daily check-in modal
function showCheckInModal() {
    const modal = document.getElementById('checkin-modal');
    if (modal) {
        modal.classList.add('active');
    }
}

// Submit check-in
async function submitCheckIn(status, message = '') {
    const user = await checkAuth();
    if (!user) return false;

    try {
        const { error } = await supabaseClient
            .from('daily_checkins')
            .insert({
                user_id: user.id,
                status,
                message,
                date: new Date().toISOString().split('T')[0]
            });

        if (error) throw error;

        closeModal('checkin-modal');
        showToast('Check-in registrado');
        return true;
    } catch (err) {
        console.error('Check-in error:', err);
        return false;
    }
}


// Load all members
async function loadAllMembers() {
    try {
        const { data, error } = await supabaseClient
            .from('users')
            .select('*')
            .order('name', { ascending: true });

        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Load members error:', err);
        return [];
    }
}

// Add new member
async function addMember(memberData) {
    try {
        const { error } = await supabaseClient
            .from('users')
            .insert({
                ...memberData,
                first_login_completed: false,
                created_at: new Date().toISOString()
            });

        if (error) throw error;
        showToast('Membro adicionado com sucesso');
        return true;
    } catch (err) {
        console.error('Add member error:', err);
        showToast('Erro ao adicionar membro', 'error');
        return false;
    }
}

// Remove member
async function removeMember(userId) {
    try {
        // Delete related data first
        const tables = [
            'user_basic_data', 'user_usmle_data', 'user_uworld_data',
            'user_uworld_progress', 'user_english_level', 'user_anki_data',
            'user_research_data', 'user_research_contacts', 'user_observerships',
            'user_background', 'user_preparation_status', 'messages',
            'study_diary', 'uworld_diary', 'landmarks', 'schedules',
            'schedule_delays', 'blog_posts', 'blog_comments',
            'research_coauthors', 'daily_checkins'
        ];

        for (const table of tables) {
            await supabaseClient.from(table).delete().eq('user_id', userId);
        }

        // Delete user
        const { error } = await supabaseClient
            .from('users')
            .delete()
            .eq('id', userId);

        if (error) throw error;
        showToast('Membro removido');
        return true;
    } catch (err) {
        console.error('Remove member error:', err);
        showToast('Erro ao remover membro', 'error');
        return false;
    }
}

// Update member data
async function updateMemberData(userId, table, data) {
    try {
        const { error } = await supabaseClient
            .from(table)
            .upsert({ user_id: userId, ...data });

        if (error) throw error;
        showToast('Dados atualizados');
        return true;
    } catch (err) {
        console.error('Update member data error:', err);
        showToast('Erro ao atualizar dados', 'error');
        return false;
    }
}

// Paste schedule from Excel
async function pasteSchedule(userId, scheduleText) {
    try {
        // Delete existing schedule
        await supabaseClient.from('schedules').delete().eq('user_id', userId);

        // Parse tab-separated values
        const lines = scheduleText.trim().split('\n');
        const scheduleItems = [];

        for (let i = 1; i < lines.length; i++) { // Skip header
            const cols = lines[i].split('\t');
            if (cols.length >= 4) {
                scheduleItems.push({
                    user_id: userId,
                    system: cols[0]?.trim(),
                    category: cols[1]?.trim(),
                    questions: parseInt(cols[2]?.trim()) || 0,
                    completed: cols[3]?.trim().toLowerCase() === 'true'
                });
            }
        }

        if (scheduleItems.length > 0) {
            const { error } = await supabaseClient
                .from('schedules')
                .insert(scheduleItems);

            if (error) throw error;
        }

        showToast('Cronograma salvo com sucesso');
        return true;
    } catch (err) {
        console.error('Paste schedule error:', err);
        showToast('Erro ao salvar cronograma', 'error');
        return false;
    }
}


// Load mentor timeline
async function loadMentorTimeline(mentorRole) {
    try {
        // Get recent check-ins
        const { data: checkins } = await supabaseClient
            .from('daily_checkins')
            .select('*, users!user_id(name)')
            .order('created_at', { ascending: false })
            .limit(20);

        // Get recent study diary entries
        const { data: studyEntries } = await supabaseClient
            .from('study_diary')
            .select('*, users!user_id(name)')
            .order('created_at', { ascending: false })
            .limit(20);

        // Get recent UWorld diary entries
        const { data: uworldEntries } = await supabaseClient
            .from('uworld_diary')
            .select('*, users!user_id(name)')
            .order('created_at', { ascending: false })
            .limit(20);

        // Get schedule delays
        const { data: delays } = await supabaseClient
            .from('schedule_delays')
            .select('*, users!user_id(name)')
            .order('created_at', { ascending: false })
            .limit(20);

        // Get blog posts
        const { data: posts } = await supabaseClient
            .from('blog_posts')
            .select('*, users!user_id(name)')
            .order('created_at', { ascending: false })
            .limit(10);

        // Combine and sort all items
        const timeline = [
            ...(checkins || []).map(c => ({ ...c, type: 'checkin' })),
            ...(studyEntries || []).map(e => ({ ...e, type: 'study_diary' })),
            ...(uworldEntries || []).map(e => ({ ...e, type: 'uworld_diary' })),
            ...(delays || []).map(d => ({ ...d, type: 'delay' })),
            ...(posts || []).map(p => ({ ...p, type: 'blog_post' }))
        ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        return timeline;
    } catch (err) {
        console.error('Load timeline error:', err);
        return [];
    }
}

// Get pending calls for mentor
async function getPendingCalls(mentorType) {
    try {
        const { data, error } = await supabaseClient
            .from('landmarks')
            .select('*, users!user_id(name, id)')
            .eq('completed', false)
            .ilike('landmark_type', `%${mentorType}%`)
            .order('is_urgent', { ascending: false })
            .order('created_at', { ascending: true });

        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('Get pending calls error:', err);
        return [];
    }
}


function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.classList.add('active');
    }
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.classList.remove('active');
    }
}

// Close modal on outside click
document.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-overlay')) {
        e.target.classList.remove('active');
    }
});


function initTabs() {
    const tabs = document.querySelectorAll('.tab');
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const tabGroup = tab.parentElement;
            const tabContents = tabGroup.nextElementSibling?.parentElement.querySelectorAll('.tab-content');

            // Remove active from all tabs
            tabGroup.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');

            // Show corresponding content
            if (tabContents) {
                tabContents.forEach(content => content.classList.remove('active'));
                const targetContent = document.querySelector(tab.dataset.target);
                if (targetContent) {
                    targetContent.classList.add('active');
                }
            }
        });
    });
}


function initAccordions() {
    const accordionHeaders = document.querySelectorAll('.accordion-header');
    accordionHeaders.forEach(header => {
        header.addEventListener('click', (e) => {
            // Don't toggle if clicking on a checkbox or its label
            if (e.target.type === 'checkbox' || e.target.tagName === 'LABEL') return;
            const item = header.parentElement;
            item.classList.toggle('active');
        });
    });
}


function initConditionalFields() {
    const conditionalTriggers = document.querySelectorAll('[data-conditional]');
    conditionalTriggers.forEach(trigger => {
        trigger.addEventListener('change', () => {
            const targetId = trigger.dataset.conditional;
            const targetValue = trigger.dataset.conditionalValue;
            const targetElement = document.getElementById(targetId);

            if (targetElement) {
                if (trigger.type === 'checkbox') {
                    targetElement.classList.toggle('visible', trigger.checked);
                } else if (trigger.type === 'radio') {
                    if (trigger.checked && trigger.value === targetValue) {
                        targetElement.classList.add('visible');
                    } else if (trigger.checked) {
                        targetElement.classList.remove('visible');
                    }
                } else {
                    targetElement.classList.toggle('visible', trigger.value === targetValue);
                }
            }
        });
    });
}


function initCharCounters() {
    const textareas = document.querySelectorAll('[data-maxlength]');
    textareas.forEach(textarea => {
        const maxLength = parseInt(textarea.dataset.maxlength);
        const counter = document.createElement('div');
        counter.className = 'char-counter';
        counter.textContent = `0/${maxLength}`;
        textarea.parentElement.appendChild(counter);

        textarea.addEventListener('input', () => {
            const length = textarea.value.length;
            counter.textContent = `${length}/${maxLength}`;

            if (length >= maxLength) {
                counter.className = 'char-counter danger';
                textarea.value = textarea.value.substring(0, maxLength);
            } else if (length >= maxLength * 0.9) {
                counter.className = 'char-counter warning';
            } else {
                counter.className = 'char-counter';
            }
        });
    });
}


function initRangeSliders() {
    const sliders = document.querySelectorAll('.range-slider');
    sliders.forEach(slider => {
        const valueDisplay = slider.parentElement.querySelector('.range-value');
        if (valueDisplay) {
            valueDisplay.textContent = slider.value + (slider.dataset.unit || '');

            slider.addEventListener('input', () => {
                valueDisplay.textContent = slider.value + (slider.dataset.unit || '');
            });
        }
    });
}


function initDragAndDrop(containerSelector) {
    const container = document.querySelector(containerSelector);
    if (!container) return;

    let draggedItem = null;

    container.addEventListener('dragstart', (e) => {
        if (e.target.classList.contains('landmark-item')) {
            draggedItem = e.target;
            e.target.classList.add('dragging');
        }
    });

    container.addEventListener('dragend', (e) => {
        if (e.target.classList.contains('landmark-item')) {
            e.target.classList.remove('dragging');
            draggedItem = null;
            updateLandmarkOrder();
        }
    });

    container.addEventListener('dragover', (e) => {
        e.preventDefault();
        const afterElement = getDragAfterElement(container, e.clientY);
        if (draggedItem) {
            if (afterElement == null) {
                container.appendChild(draggedItem);
            } else {
                container.insertBefore(draggedItem, afterElement);
            }
        }
    });
}

function getDragAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll('.landmark-item:not(.dragging)')];

    return draggableElements.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;
        if (offset < 0 && offset > closest.offset) {
            return { offset: offset, element: child };
        } else {
            return closest;
        }
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

async function updateLandmarkOrder() {
    const landmarks = document.querySelectorAll('.landmark-item');
    const updates = [];

    landmarks.forEach((item, index) => {
        const landmarkId = item.dataset.id;
        if (landmarkId) {
            updates.push(
                supabaseClient
                    .from('landmarks')
                    .update({ order_position: index })
                    .eq('id', landmarkId)
            );
        }
    });

    try {
        await Promise.all(updates);
    } catch (err) {
        console.error('Update order error:', err);
    }
}


function initMobileMenu() {
    const toggle = document.querySelector('.mobile-menu-toggle');
    const menu = document.querySelector('.nav-menu');

    if (toggle && menu) {
        toggle.addEventListener('click', () => {
            menu.classList.toggle('active');
        });
    }
}


function initNavOverflow() {
    const navMenu = document.querySelector('.nav-menu');
    if (!navMenu) return;

    const mobileToggle = document.querySelector('.mobile-menu-toggle');
    const navLinks = Array.from(navMenu.querySelectorAll(':scope > .nav-link'));
    if (navLinks.length <= 2) return;

    // Create wrapper for visible items
    const wrapper = document.createElement('div');
    wrapper.className = 'nav-overflow-wrapper';

    // Create overflow container (holds the button + dropdown)
    const overflowContainer = document.createElement('div');
    overflowContainer.className = 'nav-overflow-container';

    const overflowBtn = document.createElement('button');
    overflowBtn.className = 'nav-overflow-btn';
    overflowBtn.innerHTML = '⋯';
    overflowBtn.title = 'Mais opções';
    overflowBtn.setAttribute('aria-label', 'Mais opções de navegação');

    const dropdown = document.createElement('div');
    dropdown.className = 'nav-overflow-dropdown';

    overflowContainer.appendChild(overflowBtn);
    overflowContainer.appendChild(dropdown);

    // Move nav-links into wrapper (wrapper clips overflow)
    navLinks.forEach(link => wrapper.appendChild(link));

    // Insert wrapper and overflow container as siblings inside nav-menu
    // Container is OUTSIDE wrapper so it's not clipped by overflow:hidden
    navMenu.prepend(wrapper);
    navMenu.appendChild(overflowContainer);

    // Toggle dropdown on click
    overflowBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        dropdown.classList.toggle('open');
    });

    // Close dropdown when clicking outside
    document.addEventListener('click', () => {
        dropdown.classList.remove('open');
    });

    dropdown.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    // Distribute items between visible and overflow
    function distributeItems() {
        // On mobile, bail out — hamburger menu handles everything
        if (mobileToggle && window.getComputedStyle(mobileToggle).display !== 'none') {
            const dropdownLinks = Array.from(dropdown.querySelectorAll('.nav-link'));
            dropdownLinks.forEach(link => wrapper.appendChild(link));
            overflowBtn.style.display = 'none';
            overflowContainer.style.display = 'none';
            navMenu.classList.remove('has-overflow');
            return;
        }

        overflowContainer.style.display = '';

        // Move all links back to wrapper first
        const allLinks = Array.from(dropdown.querySelectorAll('.nav-link'));
        allLinks.forEach(link => wrapper.appendChild(link));

        // Temporarily hide button and measure
        overflowBtn.style.display = 'none';
        navMenu.classList.remove('has-overflow');

        const wrapperRect = wrapper.getBoundingClientRect();
        const availableWidth = wrapperRect.width;
        const btnWidth = 44; // approximate width of ⋯ button + gap

        // Measure each link's position
        const visibleLinks = Array.from(wrapper.querySelectorAll(':scope > .nav-link'));
        const overflowLinks = [];

        // Check from right to left which items exceed available space
        let needsOverflow = false;
        for (let i = visibleLinks.length - 1; i >= 0; i--) {
            const link = visibleLinks[i];
            const linkRect = link.getBoundingClientRect();
            const linkEnd = linkRect.right - wrapperRect.left;

            if (linkEnd > availableWidth - (needsOverflow ? btnWidth : 0)) {
                needsOverflow = true;
                overflowLinks.unshift(link);
            }
        }

        if (overflowLinks.length > 0) {
            overflowBtn.style.display = 'flex';
            navMenu.classList.add('has-overflow');

            // Move overflow items to dropdown
            overflowLinks.forEach(link => dropdown.appendChild(link));

            // Re-check: after moving items and showing button, do remaining items still fit?
            const remainingLinks = Array.from(wrapper.querySelectorAll(':scope > .nav-link'));
            for (let i = remainingLinks.length - 1; i >= 0; i--) {
                const link = remainingLinks[i];
                const linkRect = link.getBoundingClientRect();
                const linkEnd = linkRect.right - wrapperRect.left;
                if (linkEnd > availableWidth - btnWidth) {
                    dropdown.insertBefore(link, dropdown.firstChild);
                }
            }

            // Highlight button if active page is hidden in dropdown
            const hasActive = dropdown.querySelector('.nav-link.active');
            overflowBtn.classList.toggle('has-active', !!hasActive);
        } else {
            overflowBtn.style.display = 'none';
            navMenu.classList.remove('has-overflow');
        }
    }

    // Run on load and resize
    distributeItems();

    let resizeTimeout;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(distributeItems, 100);
    });
}

function updateHeaderUserInfo() {
    const user = JSON.parse(localStorage.getItem('ward_user'));
    if (user) {
        const userName = document.querySelector('.user-name');
        if (userName) {
            const name = _parseStr(user.name) || _parseStr(user.full_name) || user.email;
            userName.textContent = name ? name.split(' ')[0] : name;
        }
    }
}


function updateNavbarForRole() {
    const user = JSON.parse(localStorage.getItem('ward_user'));
    if (!user) return;

    // Get the Dashboard link in navbar
    const dashboardLink = document.querySelector('.nav-menu a[href="/dashboard"]');
    if (!dashboardLink) return;

    // Update Dashboard link based on role
    switch (user.role) {
        case 'assistente':
        case 'mentor_marcos':
            dashboardLink.href = '/mentor-dashboard-marcos';
            break;
        case 'mentor_iria':
            dashboardLink.href = '/mentor-dashboard-iria';
            break;
        case 'mentor_guilherme':
            dashboardLink.href = '/mentor-dashboard-guilherme';
            break;
        case 'mentor_fernando':
            dashboardLink.href = '/mentor-dashboard-fernando';
            break;
        case 'parceiro_donato':
            dashboardLink.href = '/mentor-dashboard-donato';
            break;
        default:
            // Keep dashboard.html for students
            dashboardLink.href = '/dashboard';
    }

    // Add mentor-specific links if mentor
    if (user.role && user.role.startsWith('mentor_')) {
        const navMenu = document.querySelector('.nav-menu');
        if (navMenu) {
            // Check if admin link already exists
            if (!navMenu.querySelector('a[href="/admin-members"]')) {
                // Add admin link for Marcos
                if (user.role === 'mentor_marcos') {
                    const adminLink = document.createElement('a');
                    adminLink.href = '/admin-members';
                    adminLink.className = 'nav-link';
                    adminLink.textContent = 'Admin';
                    navMenu.appendChild(adminLink);
                }
            }
        }
    }
}


document.addEventListener('DOMContentLoaded', () => {
    initTabs();
    initAccordions();
    initConditionalFields();
    initCharCounters();
    initRangeSliders();
    initMobileMenu();
    updateHeaderUserInfo();
    updateNavbarForRole();
    initNavOverflow();

    // OLD CODE: Check-in modal is now handled in dashboard.html with database logic
    // const user = JSON.parse(localStorage.getItem('ward_user'));
    // if (user?.first_login_completed && window.location.pathname.includes('dashboard')) {
    //     const lastCheckIn = localStorage.getItem('last_checkin_date');
    //     const today = new Date().toISOString().split('T')[0];
    //
    //     if (lastCheckIn !== today) {
    //         showCheckInModal();
    //     }
    // }
});

// Helper to get supabase client (ensures it's initialized)
function getSupabaseClient() {
    return supabaseClient;
}

// Navigate to the correct dashboard based on user role
function goToDashboard() {
    const user = JSON.parse(localStorage.getItem('ward_user'));
    if (!user) {
        window.location.href = '/';
        return;
    }

    switch (user.role) {
        case 'assistente':
        case 'mentor_marcos':
            window.location.href = '/mentor-dashboard-marcos';
            break;
        case 'mentor_iria':
            window.location.href = '/mentor-dashboard-iria';
            break;
        case 'mentor_guilherme':
            window.location.href = '/mentor-dashboard-guilherme';
            break;
        case 'mentor_fernando':
            window.location.href = '/mentor-dashboard-fernando';
            break;
        case 'assessoria':
            window.location.href = '/dashboard-assessoria-avulsa';
            break;
        case 'externo':
            window.location.href = '/dashboard-externo';
            break;
        case 'parceiro_donato':
            window.location.href = '/mentor-dashboard-donato';
            break;
        default:
            window.location.href = '/dashboard';
    }
}

// Generates unique pixel art avatars based on user name

function generatePixelAvatar(name, size = 40) {
    if (!name) name = 'User';

    // Create a hash from the name
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        const char = name.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    hash = Math.abs(hash);

    // Seeded random function
    const seededRandom = (seed) => {
        const x = Math.sin(seed) * 10000;
        return x - Math.floor(x);
    };

    // Generate colors based on hash
    const hue1 = hash % 360;
    const hue2 = (hash * 7) % 360;
    const saturation = 60 + (hash % 30);
    const lightness = 45 + (hash % 20);

    const bgColor = `hsl(${hue1}, ${saturation - 20}%, ${lightness + 35}%)`;
    const primaryColor = `hsl(${hue1}, ${saturation}%, ${lightness}%)`;
    const secondaryColor = `hsl(${hue2}, ${saturation - 10}%, ${lightness + 10}%)`;
    const accentColor = `hsl(${(hue1 + 180) % 360}, ${saturation}%, ${lightness - 10}%)`;

    // Grid size (5x5 with symmetry = 3 columns to generate)
    const gridSize = 5;
    const pixelSize = Math.floor(size / gridSize);
    const actualSize = pixelSize * gridSize;

    // Generate pattern (only left half + center, mirror for right)
    const pattern = [];
    const colsToGenerate = Math.ceil(gridSize / 2);

    for (let y = 0; y < gridSize; y++) {
        const row = [];
        for (let x = 0; x < colsToGenerate; x++) {
            const seed = hash + y * 10 + x;
            const rand = seededRandom(seed);

            // Different probabilities for different areas
            let fillProb = 0.5;

            // Center column more likely to be filled (body)
            if (x === colsToGenerate - 1 && gridSize % 2 === 1) {
                fillProb = 0.7;
            }

            // Top area (head) - moderate fill
            if (y === 0) fillProb = 0.4;

            // Middle area (face features) - high fill
            if (y === 1 || y === 2) fillProb = 0.6;

            // Bottom area (body) - high fill
            if (y >= 3) fillProb = 0.65;

            // Determine cell type: 0 = empty, 1 = primary, 2 = secondary, 3 = accent
            let cellType = 0;
            if (rand < fillProb) {
                const colorRand = seededRandom(seed * 3);
                if (colorRand < 0.6) cellType = 1;
                else if (colorRand < 0.85) cellType = 2;
                else cellType = 3;
            }

            row.push(cellType);
        }
        pattern.push(row);
    }

    // Create canvas
    const canvas = document.createElement('canvas');
    canvas.width = actualSize;
    canvas.height = actualSize;
    const ctx = canvas.getContext('2d');

    // Draw background
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, actualSize, actualSize);

    // Color map
    const colors = {
        0: null,
        1: primaryColor,
        2: secondaryColor,
        3: accentColor
    };

    // Draw pixels with symmetry
    for (let y = 0; y < gridSize; y++) {
        for (let x = 0; x < gridSize; x++) {
            // Get the pattern index (mirrored for right side)
            let patternX = x;
            if (x >= colsToGenerate) {
                patternX = gridSize - 1 - x;
            }

            const cellType = pattern[y][patternX];
            if (cellType > 0) {
                ctx.fillStyle = colors[cellType];
                ctx.fillRect(x * pixelSize, y * pixelSize, pixelSize, pixelSize);
            }
        }
    }

    // Add subtle border/shadow effect
    ctx.strokeStyle = 'rgba(0,0,0,0.1)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, actualSize - 1, actualSize - 1);

    return canvas.toDataURL('image/png');
}

// Generate avatar HTML element
function createPixelAvatarElement(name, size = 40, className = '') {
    const dataUrl = generatePixelAvatar(name, size);
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = 'Avatar';
    img.width = size;
    img.height = size;
    img.style.borderRadius = '8px';
    if (className) img.className = className;
    return img;
}

// Generate avatar as inline HTML string
function getPixelAvatarHTML(name, size = 40, className = '') {
    const dataUrl = generatePixelAvatar(name, size);
    return `<img src="${dataUrl}" alt="Avatar" width="${size}" height="${size}" style="border-radius: 8px; vertical-align: middle;" class="${className}">`;
}

// Export functions for use in HTML
window.WardApp = {
    // Supabase client accessor - use WardApp.db.from('table')
    get db() {
        return getSupabaseClient();
    },
    login,
    logout,
    checkAuth,
    showToast,
    showLoading,
    hideLoading,
    saveQuestionnaireProgress,
    loadQuestionnaireData,
    completeQuestionnaire,
    loadDashboardData,
    updateLandmark,
    addLandmarkObservation,
    loadSchedule,
    updateScheduleItem,
    signalDelay,
    loadLinks,
    addLink,
    loadBlogPosts,
    createPost,
    reactToPost,
    loadComments,
    addComment,
    loadResearchProjects,
    createResearchProject,
    loadStudyDiary,
    addStudyDiaryEntry,
    loadUWorldDiary,
    addUWorldDiaryEntry,
    submitCheckIn,
    loadAllMembers,
    addMember,
    removeMember,
    updateMemberData,
    pasteSchedule,
    loadMentorTimeline,
    getPendingCalls,
    openModal,
    closeModal,
    initDragAndDrop,
    formatDate,
    formatDateInput,
    getTodayString,
    parseLocalDate,
    daysRemaining,
    goToDashboard,
    // Data processing utilities
    _fmt: _fmtStr,
    _prs: _parseStr,
    _fmtU: (obj) => _fmtObj(obj, _sflds),
    _prsU: (obj) => _parseObj(obj, _sflds),
    // Pixel avatar generator
    generatePixelAvatar,
    createPixelAvatarElement,
    getPixelAvatarHTML
};
