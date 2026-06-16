const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

const PLATFORMS = ['netflix','spotify','disney','hbo','max','prime','amazon','youtube','crunchyroll','twitch','paramount','apple tv','apple','deezer','canva','duolingo','plex','mubi'];

function parseSale(text) {
  const lower = text.toLowerCase();

  let source = null;
  if (lower.includes('proveedor') || lower.includes('provider')) source = 'provider';
  else if (lower.includes('propio') || lower.includes('stock propio') || lower.includes('mio') || lower.includes('own')) source = 'own';

  let type = null;
  if (lower.includes('perfil') || lower.includes('profile')) type = 'profile';
  else if (lower.includes('completa') || lower.includes('full') || lower.includes('entera') || lower.includes('cuenta completa')) type = 'full';

  let platform = null;
  for (const p of PLATFORMS) { if (lower.includes(p)) { platform = p; break; } }

  // Client name after "para", "cliente", etc.
  let clientName = null;
  const cm = text.match(/(?:para|cliente|a|comprador)\s+([A-Za-z\u00C0-\u017E][A-Za-z\u00C0-\u017E\s]{1,28})(?=\s+(?:precio|a\s*\$|\$|\d|mes|orden|nombre)|[,.]|$)/i);
  if (cm) clientName = cm[1].trim();

  let price = null;
  const pm = text.match(/(?:precio|a|por|vale|cuesta)\s*\$?\s*(\d+(?:[.,]\d{1,2})?)/i) || text.match(/\$\s*(\d+(?:[.,]\d{1,2})?)/);
  if (pm) price = parseFloat(pm[1].replace(',', '.'));

  let duration = null;
  const dm = text.match(/(\d+)\s*mes(?:es)?/i);
  if (dm) duration = parseInt(dm[1]);
  else if (lower.includes('mes')) duration = 1;

  // Profile count
  let profileCount = 1;
  const pcm = text.match(/(\d+)\s*(?:perfiles?|slots?|espacios?)/i);
  if (pcm) profileCount = parseInt(pcm[1]);

  // Base name for auto-numbering profiles
  // Patterns: "nombrelos gamsgo", "llamados gamsgo", "nombre base gamsgo", "nombre gamsgo"
  let baseName = null;
  const bnm = text.match(/(?:nombra(?:los?)?|llama(?:los?)?|nombre(?:s)?\s*(?:base)?|llamen)\s+([A-Za-z\u00C0-\u017E][A-Za-z\u00C0-\u017E0-9]{1,25})(?:\s+(?:con\s+num(?:ero)?s?|y\s+num(?:ero)?s?|numerados?))?/i);
  if (bnm) baseName = bnm[1].trim();

  // Order numbers: "ordenes 101 102 103", "orden 123", "pedidos ORD-1, ORD-2"
  let orderNumbers = [];
  // Multiple order numbers separated by commas/spaces
  const onMultiple = text.match(/(?:ordenes?|pedidos?|refs?)\s+((?:[\w-]+[\s,]+){1,20}[\w-]+)/i);
  if (onMultiple) {
    orderNumbers = onMultiple[1].split(/[\s,]+/).map(n => n.trim()).filter(n => n.length > 0);
  } else {
    // Single order number
    const onSingle = text.match(/(?:orden|pedido|ref|#)\s*[:#]?\s*([A-Za-z0-9-]{2,20})/i);
    if (onSingle) orderNumbers = [onSingle[1]];
  }

  return { source, type, platform, clientName, price, duration, profileCount, baseName, orderNumbers };
}

// Build list of profiles to create based on intent
function buildProfileList(intent) {
  const cnt = intent.profileCount || 1;
  const profiles = [];
  for (let i = 0; i < cnt; i++) {
    let name = null;
    if (intent.baseName) {
      name = intent.baseName + (i + 1);
    } else if (intent.clientName) {
      name = cnt > 1 ? intent.clientName + ' ' + (i + 1) : intent.clientName;
    }
    const orderNum = intent.orderNumbers.length > 0
      ? (intent.orderNumbers[i] || intent.orderNumbers[0])
      : null;
    profiles.push({ name, orderNumber: orderNum });
  }
  return profiles;
}

app.get('/api/healthz', (_req, res) => res.json({ ok: true }));

app.post('/api/register', async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'DATABASE_URL no configurada' });
  const { type, source, accountId, price, platform, email, password, duration, profiles } = req.body;
  const today = new Date().toISOString().split('T')[0];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let saleId;

    if (type === 'full') {
      const p = profiles && profiles[0] ? profiles[0] : {};
      const r = await client.query(
        'INSERT INTO full_account_sales (email,password,platform,client_name,sale_price,purchase_date,account_source,account_id,status,duration,order_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,\'active\',$9,$10) RETURNING id',
        [email, password, platform, p.name||null, price||null, today, source, accountId||null, duration||null, p.orderNumber||null]
      );
      saleId = r.rows[0].id;
      if (accountId && source === 'own') await client.query('UPDATE own_accounts SET status=\'sold\' WHERE id=$1', [accountId]);
      else if (accountId && source === 'provider') await client.query('UPDATE provider_accounts SET status=\'in_use\' WHERE id=$1', [accountId]);
    } else {
      const cnt = profiles ? profiles.length : 1;
      const ppp = price || null;
      const total = price ? price * cnt : null;
      const firstName = profiles && profiles[0] ? profiles[0].name : null;
      const g = await client.query(
        'INSERT INTO profile_groups (email,password,platform,duration,profiles_count,price_per_profile,sale_price,account_source,account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
        [email, password, platform, duration||null, cnt, ppp, total, source, accountId||null]
      );
      saleId = g.rows[0].id;
      for (const prof of (profiles || [{ name: firstName, orderNumber: null }])) {
        await client.query(
          'INSERT INTO profile_sales (group_id,client_name,purchase_date,status,order_number) VALUES ($1,$2,$3,\'active\',$4)',
          [saleId, prof.name||null, today, prof.orderNumber||null]
        );
      }
      if (accountId && source === 'own') await client.query('UPDATE own_accounts SET status=\'sold\' WHERE id=$1', [accountId]);
      else if (accountId && source === 'provider') await client.query('UPDATE provider_accounts SET status=\'in_use\' WHERE id=$1', [accountId]);
    }
    await client.query('COMMIT');
    res.json({ id: saleId });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.post('/api/chat', async (req, res) => {
  const { message } = req.body;
  if (!pool) return res.json({ type: 'error', text: 'Configura DATABASE_URL en Render para usar el asistente.' });

  const lower = message.toLowerCase().trim();
  const CONFIRM = ['si','sí','si.','sí.','yes','dale','ok','confirmar','confirma','listo','correcto','va','vamos','registra','hazlo','adelante','perfecto'];
  const CANCEL  = ['no','no.','cancelar','cancela','cancel','nope','para','stop'];

  if (CONFIRM.some(w => lower === w)) return res.json({ type: 'confirm' });
  if (CANCEL.some(w => lower === w))  return res.json({ type: 'cancel', text: 'Cancelado. Que otra venta quieres registrar?' });

  const intent = parseSale(message);
  const missing = [];
  if (!intent.source)   missing.push('**proveedor** o **stock propio**');
  if (!intent.type)     missing.push('**perfil** o **cuenta completa**');
  if (!intent.platform) missing.push('la **plataforma** (Disney, Netflix...)');

  if (!intent.source && !intent.type && !intent.platform) {
    return res.json({
      type: 'hint',
      text: 'Dime que venta quieres registrar. Ejemplos:\n\n"Disney proveedor 7 perfiles nombrelos gamsgo precio 5"\n"Netflix proveedor cuenta completa para Juan precio 15"\n"Spotify stock propio perfil para Maria precio 8"'
    });
  }

  if (missing.length > 0) {
    return res.json({ type: 'missing', text: 'Casi lo tengo! Solo me falta: ' + missing.join(' y ') + '. Puedes completarlo?', intent });
  }

  // Build profile list
  const profileList = buildProfileList(intent);

  // Search available account
  let account = null;
  try {
    const table   = intent.source === 'provider' ? 'provider_accounts' : 'own_accounts';
    const statusV = intent.source === 'provider' ? 'active' : 'available';
    const r = await pool.query(
      'SELECT id,email,password,platform FROM ' + table + ' WHERE status=$1 AND platform ILIKE $2 ORDER BY id ASC LIMIT 1',
      [statusV, '%' + intent.platform + '%']
    );
    if (r.rows.length > 0) account = r.rows[0];
  } catch (_) {}

  const pDisplay = intent.platform.charAt(0).toUpperCase() + intent.platform.slice(1);
  const sDisplay = intent.source === 'provider' ? 'Proveedor' : 'Stock Propio';
  const tDisplay = intent.type === 'full' ? 'Cuenta Completa' : 'Perfil';

  const summary = {
    platform:    pDisplay,
    source:      sDisplay,
    type:        tDisplay,
    price:       intent.price,
    duration:    intent.duration,
    profileList,
    account:     account ? account.email : null
  };

  if (account) {
    return res.json({ type: 'confirm_prompt', summary, intent, profileList, account });
  } else {
    return res.json({ type: 'no_account', summary, intent, profileList });
  }
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log('Servidor en puerto', PORT));
