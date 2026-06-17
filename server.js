const express = require('express');
const path    = require('path');
const { Pool } = require('pg');

const app  = express();
const PORT = process.env.PORT || 3000;
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

// ─── Helpers ─────────────────────────────────────────────────────────────────

const PLATFORMS = ['netflix','spotify','disney','hbo','max','prime','amazon','youtube',
  'crunchyroll','twitch','paramount','apple','deezer','canva','duolingo','plex','mubi','vix'];

function extractPlatform(t) {
  const l = t.toLowerCase();
  return PLATFORMS.find(p => l.includes(p)) || null;
}
function extractEmail(t) {
  const m = t.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i);
  return m ? m[0] : null;
}
function extractPrice(t) {
  const m = t.match(/(?:precio|a|vale|cuesta|por|:)?\s*\$?\s*(\d+(?:[.,]\d{1,2})?)/i)
          || t.match(/\$\s*(\d+(?:[.,]\d{1,2})?)/);
  return m ? parseFloat(m[1].replace(',','.')) : null;
}
function extractDays(t) {
  const m = t.match(/(\d+)\s*d[ií]a/i);
  if (m) return parseInt(m[1]);
  if (/esta\s+semana/.test(t)) return 7;
  if (/este\s+mes/.test(t))   return 30;
  if (/mañana/.test(t))       return 1;
  return 7;
}
function extractNewEmail(t) {
  const emails = [...t.matchAll(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi)].map(m=>m[0]);
  return emails.length >= 2 ? { old: emails[0], nuevo: emails[1] } : null;
}

// ─── Intent detection ─────────────────────────────────────────────────────────

function detectIntent(text) {
  const l = text.toLowerCase().trim();

  if (/^\*+$|^★$|^menu$|^men[uú]$|^start$|^\/$/.test(l))
    return { intent: 'menu' };

  if (/elimina[r ]?\s*(todos?\s+los?\s+)?venci|borra[r ]?\s*(todos?\s+los?\s+)?venci|limpiar?\s*(los?\s+)?venci|limpiar?\s+base|borrar?\s+todo\s+lo\s+venci/.test(l))
    return { intent: 'cleanup' };

  if (/venc|caduc|expirar|por\s+vencer|cu[aá]nto\s+(?:les?\s+)?queda/.test(l))
    return { intent: 'expiring', dias: extractDays(l) };

  if (/registr|nueva?\s+venta|anotar|guardar\s+venta|agrega[r ]/.test(l)) {
    if (/perfil/.test(l))              return { intent: 'show_form', form: 'profile', platform: extractPlatform(l) };
    if (/complet|entera|full/.test(l)) return { intent: 'show_form', form: 'full',    platform: extractPlatform(l) };
    return { intent: 'ask_type' };
  }

  if (/actualiz|cambia[r ]?\s*(?:el\s+)?correo|reemplaz\w*\s*(?:el\s+)?correo|modific\w*\s*(?:el\s+)?correo/.test(l)) {
    const emails = extractNewEmail(l);
    return { intent: 'update_email', emails };
  }

  if (/actualiz|cambia[r ]?\s*(?:la\s+)?clave|cambia[r ]?\s*(?:la\s+)?contrase/.test(l)) {
    return { intent: 'update_pass' };
  }

  if (/pedido|n[uú]m(?:ero)?\s*(?:de\s+)?orden|order\s+n[uú]m|historial\s+de/.test(l)) {
    const email = extractEmail(text);
    const nameM = text.match(/(?:de|del?)\s+([A-Za-z\u00C0-\u017E][A-Za-z\u00C0-\u017E\s]{2,25})(?:\s|$)/i);
    return { intent: 'search_orders', query: email || (nameM ? nameM[1].trim() : null), raw: text };
  }

  if (/cu[aá]nto\s+stock|stock\s+disponible|inventario|cu[aá]ntas?\s+cuenta|hay\s+disponible/.test(l))
    return { intent: 'stock' };

  if (/busca[r ]?\s*(?:una\s+)?cuenta|hay\s+(?:cuenta|netflix|disney|spotify|hbo)/.test(l))
    return { intent: 'search_account', platform: extractPlatform(l),
             source: l.includes('propio') ? 'own' : l.includes('proveed') ? 'provider' : 'ambos' };

  if (/hola|buenas|buen[ao]s?\s+d[ií]as|buen[ao]s?\s+tarde|inicio|start/.test(l))
    return { intent: 'greeting' };

  if (/ayuda|qu[eé]\s+puedes|comandos|opciones|help/.test(l))
    return { intent: 'help' };

  return { intent: 'unknown', raw: text };
}

// ─── DB operations ────────────────────────────────────────────────────────────

async function getExpiring(dias) {
  const [fa, ps] = await Promise.all([
    pool.query(`
      SELECT platform, client_name, email, account_source,
             (purchase_date + (duration * INTERVAL '30 days'))::date AS vence,
             EXTRACT(DAY FROM (purchase_date + (duration * INTERVAL '30 days')) - NOW())::int AS dias_restantes
      FROM full_account_sales
      WHERE status='active' AND duration IS NOT NULL
        AND (purchase_date + (duration * INTERVAL '30 days')) BETWEEN NOW() AND NOW() + ($1 || ' days')::INTERVAL
      ORDER BY vence ASC`, [dias]),
    pool.query(`
      SELECT pg.platform, ps.client_name, pg.email, pg.account_source,
             (ps.purchase_date + (pg.duration * INTERVAL '30 days'))::date AS vence,
             EXTRACT(DAY FROM (ps.purchase_date + (pg.duration * INTERVAL '30 days')) - NOW())::int AS dias_restantes
      FROM profile_sales ps JOIN profile_groups pg ON pg.id = ps.group_id
      WHERE ps.status='active' AND pg.duration IS NOT NULL
        AND (ps.purchase_date + (pg.duration * INTERVAL '30 days')) BETWEEN NOW() AND NOW() + ($1 || ' days')::INTERVAL
      ORDER BY vence ASC`, [dias])
  ]);
  return { completas: fa.rows, perfiles: ps.rows };
}

async function getStock() {
  const [p, o] = await Promise.all([
    pool.query(`SELECT platform, COUNT(*) AS n FROM provider_accounts WHERE status='active'    GROUP BY platform ORDER BY n DESC`),
    pool.query(`SELECT platform, COUNT(*) AS n FROM own_accounts        WHERE status='available' GROUP BY platform ORDER BY n DESC`)
  ]);
  return { proveedor: p.rows, propio: o.rows };
}

async function searchOrders(query) {
  const pat = '%' + query + '%';
  const [fa, ps] = await Promise.all([
    pool.query(`
      SELECT order_number, platform, client_name, email, sale_price, purchase_date, account_source
      FROM full_account_sales WHERE email ILIKE $1 OR client_name ILIKE $1 OR order_number ILIKE $1
      ORDER BY purchase_date DESC LIMIT 20`, [pat]),
    pool.query(`
      SELECT ps.order_number, pg.platform, ps.client_name, pg.email, pg.price_per_profile AS sale_price,
             ps.purchase_date, pg.account_source
      FROM profile_sales ps JOIN profile_groups pg ON pg.id = ps.group_id
      WHERE pg.email ILIKE $1 OR ps.client_name ILIKE $1 OR ps.order_number ILIKE $1
      ORDER BY ps.purchase_date DESC LIMIT 20`, [pat])
  ]);
  return { completas: fa.rows, perfiles: ps.rows };
}

async function searchAccounts(platform, source) {
  const pat = '%' + (platform||'') + '%';
  const res = {};
  if (source === 'provider' || source === 'ambos') {
    const r = await pool.query(`SELECT id,email,password,platform FROM provider_accounts WHERE status='active'    AND platform ILIKE $1 LIMIT 5`, [pat]);
    res.proveedor = r.rows;
  }
  if (source === 'own' || source === 'ambos') {
    const r = await pool.query(`SELECT id,email,password,platform FROM own_accounts    WHERE status='available' AND platform ILIKE $1 LIMIT 5`, [pat]);
    res.stock_propio = r.rows;
  }
  return res;
}

async function updateEmail(oldEmail, newEmail, newPass) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const log = [];
    const passSet = newPass ? ', password=$2' : '';
    const params  = newPass ? [newEmail, newPass, oldEmail] : [newEmail, oldEmail];
    const refOld  = newPass ? '$3' : '$2';
    for (const t of ['provider_accounts','own_accounts','full_account_sales','profile_groups']) {
      const r = await client.query(`UPDATE ${t} SET email=$1${passSet} WHERE email=${refOld} RETURNING id`, params);
      if (r.rowCount > 0) log.push(`${t} (${r.rowCount} fila${r.rowCount>1?'s':''})`);
    }
    await client.query('COMMIT');
    return { ok: true, log };
  } catch(e) {
    await client.query('ROLLBACK');
    return { ok: false, error: e.message };
  } finally { client.release(); }
}

async function cleanupExpired() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Guardar IDs de cuentas a liberar
    const expFull = await client.query(`
      SELECT account_id, account_source FROM full_account_sales
      WHERE duration IS NOT NULL AND (purchase_date + (duration * INTERVAL '30 days')) < NOW()
        AND account_id IS NOT NULL`);
    const expGroups = await client.query(`
      SELECT DISTINCT pg.account_id, pg.account_source FROM profile_groups pg
      JOIN profile_sales ps ON ps.group_id = pg.id
      WHERE pg.duration IS NOT NULL AND (ps.purchase_date + (pg.duration * INTERVAL '30 days')) < NOW()
        AND pg.account_id IS NOT NULL`);

    // Eliminar profile_sales vencidos
    const ps = await client.query(`
      DELETE FROM profile_sales ps USING profile_groups pg
      WHERE ps.group_id = pg.id AND pg.duration IS NOT NULL
        AND (ps.purchase_date + (pg.duration * INTERVAL '30 days')) < NOW()`);

    // Eliminar profile_groups sin perfiles restantes
    const pg = await client.query(`
      DELETE FROM profile_groups
      WHERE id NOT IN (SELECT DISTINCT group_id FROM profile_sales WHERE group_id IS NOT NULL)`);

    // Eliminar full_account_sales vencidos
    const fa = await client.query(`
      DELETE FROM full_account_sales
      WHERE duration IS NOT NULL AND (purchase_date + (duration * INTERVAL '30 days')) < NOW()`);

    // Liberar cuentas (restaurar status)
    for (const row of [...expFull.rows, ...expGroups.rows]) {
      if (row.account_id) {
        if (row.account_source === 'provider')
          await client.query("UPDATE provider_accounts SET status='active' WHERE id=$1", [row.account_id]);
        if (row.account_source === 'own')
          await client.query("UPDATE own_accounts SET status='available' WHERE id=$1", [row.account_id]);
      }
    }

    await client.query('COMMIT');
    return { ok: true, perfiles: ps.rowCount, grupos: pg.rowCount, completas: fa.rowCount };
  } catch(e) {
    await client.query('ROLLBACK');
    return { ok: false, error: e.message };
  } finally { client.release(); }
}

// ─── Register sale ────────────────────────────────────────────────────────────

app.post('/api/register', async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Sin base de datos' });
  const { type, source, platform, email, password, price, duration, accountId, profiles } = req.body;
  const today  = new Date().toISOString().split('T')[0];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let saleId;
    if (type === 'full') {
      const p = (profiles||[])[0] || {};
      const r = await client.query(
        `INSERT INTO full_account_sales
           (email,password,platform,client_name,sale_price,purchase_date,account_source,account_id,status,duration,order_number)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$10) RETURNING id`,
        [email, password, platform, p.name||null, price||null, today, source, accountId||null, duration||null, p.orderNumber||null]
      );
      saleId = r.rows[0].id;
      if (accountId) {
        if (source==='own')      await client.query("UPDATE own_accounts      SET status='sold'   WHERE id=$1",[accountId]);
        if (source==='provider') await client.query("UPDATE provider_accounts SET status='in_use' WHERE id=$1",[accountId]);
      }
    } else {
      const cnt   = (profiles||[]).length || 1;
      const total = price ? price * cnt : null;
      const g = await client.query(
        `INSERT INTO profile_groups (email,password,platform,duration,profiles_count,price_per_profile,sale_price,account_source,account_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [email, password, platform, duration||null, cnt, price||null, total, source, accountId||null]
      );
      saleId = g.rows[0].id;
      for (const p of (profiles||[{name:null,orderNumber:null}])) {
        await client.query(
          "INSERT INTO profile_sales (group_id,client_name,purchase_date,status,order_number) VALUES ($1,$2,$3,'active',$4)",
          [saleId, p.name||null, today, p.orderNumber||null]
        );
      }
      if (accountId) {
        if (source==='own')      await client.query("UPDATE own_accounts      SET status='sold'   WHERE id=$1",[accountId]);
        if (source==='provider') await client.query("UPDATE provider_accounts SET status='in_use' WHERE id=$1",[accountId]);
      }
    }
    await client.query('COMMIT');
    res.json({ id: saleId });
  } catch(e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally { client.release(); }
});

// ─── Search accounts endpoint ─────────────────────────────────────────────────

app.post('/api/accounts/search', async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Sin base de datos' });
  const { source, platform } = req.body;
  try { res.json(await searchAccounts(platform, source)); }
  catch(e) { res.status(500).json({ error: e.message }); }
});

// ─── Cleanup expired endpoint ─────────────────────────────────────────────────

app.post('/api/cleanup-expired', async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Sin base de datos' });
  try { res.json(await cleanupExpired()); }
  catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ─── Main chat endpoint ───────────────────────────────────────────────────────

app.post('/api/chat', async (req, res) => {
  const { message, action, data } = req.body;

  if (action === 'do_update_email') {
    if (!pool) return res.json({ reply: '❌ Sin base de datos.' });
    try {
      const r = await updateEmail(data.old, data.nuevo, data.pass||null);
      if (r.ok) {
        const where = r.log.length ? r.log.join(', ') : 'ninguna tabla (correo no encontrado)';
        return res.json({ reply: `✅ Correo actualizado correctamente.\nActualizado en: ${where}` });
      }
      return res.json({ reply: '❌ Error: ' + r.error });
    } catch(e) { return res.json({ reply: '❌ Error: ' + e.message }); }
  }

  if (action === 'do_cleanup') {
    if (!pool) return res.json({ reply: '❌ Sin base de datos.' });
    try {
      const r = await cleanupExpired();
      if (r.ok) {
        const total = r.perfiles + r.completas;
        if (total === 0) return res.json({ reply: '✅ No había registros vencidos. La base de datos ya estaba limpia.' });
        return res.json({ reply: `🗑️ **Limpieza completada:**\n\n• Cuentas completas eliminadas: **${r.completas}**\n• Perfiles eliminados: **${r.perfiles}**\n• Grupos de perfiles eliminados: **${r.grupos}**\n\n✅ No queda ningún registro vencido en la base de datos.` });
      }
      return res.json({ reply: '❌ Error al limpiar: ' + r.error });
    } catch(e) { return res.json({ reply: '❌ Error: ' + e.message }); }
  }

  if (!pool) {
    return res.json({ reply: '⚠️ La base de datos no está configurada todavía.' });
  }

  const { intent, dias, emails, platform, source, query, form } = detectIntent(message);

  try {
    if (intent === 'menu') {
      return res.json({ reply: '¿Qué deseas hacer?', action: 'show_menu' });
    }

    if (intent === 'cleanup') {
      return res.json({
        reply: '⚠️ Esto eliminará **permanentemente** todos los registros vencidos de la base de datos. Esta acción no se puede deshacer. ¿Confirmas?',
        action: 'confirm_cleanup'
      });
    }

    if (intent === 'greeting') {
      return res.json({ reply: '¡Hola! 👋 ¿Qué necesitas hoy?\n\nEscribe **\\*** para ver el menú de opciones, o dime directamente qué necesitas.' });
    }

    if (intent === 'help') {
      return res.json({ reply: '📋 **Lo que puedo hacer:**\n\n📝 *Registrar ventas*\n• "Registrar perfil Disney"\n• "Registrar cuenta completa Netflix"\n\n📅 *Vencimientos*\n• "Qué cuentas vencen esta semana"\n• "Qué vence en 15 días"\n\n🔍 *Buscar pedidos*\n• "Dame los pedidos del correo usuario@gmail.com"\n\n📦 *Stock*\n• "Cuánto stock disponible hay"\n\n✏️ *Actualizar correo*\n• "Reemplaza viejo@correo.com por nuevo@correo.com"\n\n🗑️ *Eliminar vencidos*\n• "Eliminar registros vencidos"\n\n💡 *Tip:* Escribe **\\*** para ver el menú visual de opciones.' });
    }

    if (intent === 'show_form') {
      return res.json({
        reply: form === 'profile'
          ? `Claro, voy a registrar un perfil${platform ? ' de **'+platform.charAt(0).toUpperCase()+platform.slice(1)+'**' : ''}. Completa el formulario:`
          : `Claro, voy a registrar una cuenta completa${platform ? ' de **'+platform.charAt(0).toUpperCase()+platform.slice(1)+'**' : ''}. Completa el formulario:`,
        action: form === 'profile' ? 'show_profile_form' : 'show_full_form',
        prefill: { platform: platform || '' }
      });
    }

    if (intent === 'ask_type') {
      return res.json({ reply: '¿Qué tipo de venta quieres registrar?', action: 'ask_type' });
    }

    if (intent === 'expiring') {
      const r = await getExpiring(dias);
      const total = r.completas.length + r.perfiles.length;
      if (total === 0) {
        return res.json({ reply: `✅ No hay cuentas que venzan en los próximos **${dias} días**.` });
      }
      let reply = `📅 **Cuentas que vencen en ${dias} días** (${total} total):\n\n`;
      if (r.completas.length) {
        reply += `**Cuentas completas (${r.completas.length}):**\n`;
        r.completas.forEach(c => {
          const dias_r = c.dias_restantes != null ? ` — ${c.dias_restantes}d` : '';
          reply += `• ${c.platform?.toUpperCase()||'?'} | ${c.client_name||'—'} | ${c.email}${dias_r} → vence ${c.vence}\n`;
        });
        reply += '\n';
      }
      if (r.perfiles.length) {
        reply += `**Perfiles (${r.perfiles.length}):**\n`;
        r.perfiles.forEach(p => {
          const dias_r = p.dias_restantes != null ? ` — ${p.dias_restantes}d` : '';
          reply += `• ${p.platform?.toUpperCase()||'?'} | ${p.client_name||'—'} | ${p.email}${dias_r} → vence ${p.vence}\n`;
        });
      }
      return res.json({ reply });
    }

    if (intent === 'stock') {
      const s = await getStock();
      let reply = '📦 **Stock disponible:**\n\n';
      if (s.proveedor.length) {
        reply += '**Proveedor:**\n';
        s.proveedor.forEach(r => reply += `• ${r.platform?.toUpperCase()||'?'}: ${r.n} cuenta${r.n>1?'s':''}\n`);
        reply += '\n';
      } else reply += '_Proveedor: sin stock_\n\n';
      if (s.propio.length) {
        reply += '**Stock propio:**\n';
        s.propio.forEach(r => reply += `• ${r.platform?.toUpperCase()||'?'}: ${r.n} cuenta${r.n>1?'s':''}\n`);
      } else reply += '_Stock propio: sin cuentas disponibles_';
      return res.json({ reply });
    }

    if (intent === 'search_orders') {
      if (!query) return res.json({ reply: '¿De qué correo o cliente quieres los pedidos? Dime el correo o nombre.' });
      const r = await searchOrders(query);
      const total = r.completas.length + r.perfiles.length;
      if (total === 0) return res.json({ reply: `🔍 No encontré pedidos para **"${query}"**.` });
      let reply = `🔍 **Pedidos para "${query}"** (${total} resultado${total>1?'s':''}):\n\n`;
      if (r.completas.length) {
        reply += `**Cuentas completas:**\n`;
        r.completas.forEach(x => reply += `• Orden: **${x.order_number||'sin orden'}** | ${x.platform?.toUpperCase()||'?'} | ${x.client_name||'—'} | $${x.sale_price||'—'} | ${x.purchase_date?.toISOString?.()?.split('T')[0]||x.purchase_date||'—'}\n`);
        reply += '\n';
      }
      if (r.perfiles.length) {
        reply += `**Perfiles:**\n`;
        r.perfiles.forEach(x => reply += `• Orden: **${x.order_number||'sin orden'}** | ${x.platform?.toUpperCase()||'?'} | ${x.client_name||'—'} | $${x.sale_price||'—'} | ${x.purchase_date?.toISOString?.()?.split('T')[0]||x.purchase_date||'—'}\n`);
      }
      return res.json({ reply });
    }

    if (intent === 'search_account') {
      if (!platform) return res.json({ reply: '¿Qué plataforma quieres buscar? (Ej: Netflix, Disney, Spotify...)' });
      const r = await searchAccounts(platform, source||'ambos');
      let reply = `🔍 **Cuentas disponibles de ${platform.charAt(0).toUpperCase()+platform.slice(1)}:**\n\n`;
      let found = false;
      if (r.proveedor?.length) { reply += `**Proveedor:**\n`; r.proveedor.forEach(a => reply += `• ${a.email}\n`); reply+='\n'; found=true; }
      if (r.stock_propio?.length) { reply += `**Stock propio:**\n`; r.stock_propio.forEach(a => reply += `• ${a.email}\n`); found=true; }
      if (!found) reply += '_No hay cuentas disponibles de esta plataforma._';
      return res.json({ reply });
    }

    if (intent === 'update_email') {
      if (!emails) {
        return res.json({ reply: 'Para actualizar un correo necesito los dos. Ejemplo:\n_"Reemplaza correo **viejo@correo.com** por **nuevo@correo.com**"_' });
      }
      return res.json({
        reply: `¿Confirmas este cambio de correo en **todas** las tablas?\n\n• Correo actual: \`${emails.old}\`\n• Correo nuevo: \`${emails.nuevo}\`\n\n_(Se actualizará en: proveedor, stock propio, ventas completas y grupos de perfiles)_`,
        action: 'confirm_update_email',
        data: emails
      });
    }

    if (intent === 'update_pass') {
      return res.json({ reply: 'Para actualizar la contraseña dime el correo y la nueva clave, o dime los dos correos si también cambió el correo.' });
    }

    return res.json({
      reply: 'No entendí bien eso 🤔\n\nEscribe **\\*** para ver el menú de opciones, o escribe **"ayuda"** para ver los comandos disponibles.'
    });

  } catch(e) {
    return res.json({ reply: '❌ Error interno: ' + e.message });
  }
});

app.get('/api/healthz', (_req, res) => res.json({ ok: true, db: !!pool }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log('Puerto', PORT));
