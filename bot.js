#!/usr/bin/env node
/**
 * bot.js — Automação de login + sessão para os sites (plataforma "lobby" white-label).
 *
 *   login : abre o site (headless), preenche usuário/senha, faz login e salva a
 *           sessão (cookies + localStorage) em sessions/<site>/<usuario>.json
 *   open  : recarrega a sessão salva e abre o site JÁ LOGADO, sem digitar nada,
 *           e tira screenshot provando que entrou logado.
 *   list  : mostra sites, usuários e quem já tem sessão salva.
 *
 * Como funciona a sessão:
 *   Após o login o site grava um token JWT + session_key no localStorage
 *   (chave `web__lobby__persisted__user`), espelhado também em cookie. O Playwright
 *   salva ambos via `storageState()`. Recarregar esse estado = voltar logado.
 *
 * Uso:
 *   node bot.js list
 *   node bot.js login <usuario>           # busca o usuário em accounts.json e loga
 *   node bot.js login --site 888win       # loga todos os usuários de um site
 *   node bot.js login --all               # loga todos os usuários de todos os sites
 *   node bot.js open <usuario>            # abre a sessão salva (já logado)
 *   node bot.js open --all                # abre/verifica todas as sessões salvas
 *
 * Opções:
 *   --headed   abre uma janela pequena (visível) em vez de headless (sem janela)
 *   --tiny     viewport bem pequeno (usar junto com --headed)
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'accounts.json');
const SESSIONS_DIR = path.join(ROOT, 'sessions');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- util ----------
const sanitize = (name) => String(name).replace(/[^a-zA-Z0-9._-]/g, '_');
function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(
      '❌  accounts.json não encontrado.\n' +
        '    Copie accounts.example.json para accounts.json e preencha suas credenciais:\n' +
        '      cp accounts.example.json accounts.json'
    );
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).sites;
}
const sessionFile = (siteKey, username) => path.join(SESSIONS_DIR, siteKey, sanitize(username) + '.json');
const hasSession = (siteKey, username) => fs.existsSync(sessionFile(siteKey, username));

function findUser(config, username) {
  for (const [siteKey, site] of Object.entries(config)) {
    const u = site.users.find((x) => x.username.toLowerCase() === String(username).toLowerCase());
    if (u) return { siteKey, site, user: u };
  }
  return null;
}

// ---------- estado de login (marcador no localStorage) ----------
// Logado ⇔ existe token (jwt/session_key) E platformId não é "guest".
function readMarker(page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem('web__lobby__persisted__user');
    try {
      const ui = raw ? JSON.parse(raw).userInfos : null;
      return {
        loggedIn: !!(ui && (ui.jwt_token || ui.session_key) && !/guest/i.test(String(ui.platfromid || ''))),
        platformId: ui ? ui.platfromid : null,
        realname: ui ? ui.realname : null,
        email: ui ? ui.email : null,
      };
    } catch {
      return { loggedIn: false, platformId: null, realname: null };
    }
  });
}

// ---------- navegador ----------
async function makeContext(browser, { storageState = null, headed = false, tiny = false } = {}) {
  const ctx = await browser.newContext({
    viewport: tiny ? { width: 460, height: 360 } : { width: 1280, height: 900 },
    userAgent: UA,
    locale: 'pt-BR',
    storageState: storageState || undefined,
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  return ctx;
}

// O formulário de login é renderizado DEPOIS do de registro no DOM. Como os dois
// compartilham os mesmos placeholders, usamos .last() para mirar sempre os do login.
const accountField = (page) =>
  page.locator('input[placeholder*="Celular"], input[placeholder*="Conta"], input[placeholder*="E-mail"]').last();
const passwordField = (page) =>
  page.locator('input[placeholder*="senha" i], input[placeholder*="password" i]').last();

// ---------- detecção de bloqueio (captcha / erro) ----------
async function blockers(page) {
  return page.evaluate(() => {
    const captcha = document.querySelector('iframe[src*="geetest"], .geetest_panel, .geetest_holder, [class*="captcha"]');
    if (captcha) return 'captcha (GeeTest) detectado — é preciso resolver manualmente';
    // pega textos de toasts/avisos que aparecem na tela
    const seen = new Set();
    document.querySelectorAll('[class*="toast"], [class*="Toast"], [class*="message"], [class*="Message"], [class*="dialog"], [class*="Dialog"], [class*="reminder"], [class*="Lembrete"]').forEach((el) => {
      const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
      if (t && t.length < 180) seen.add(t);
    });
    const msgs = [...seen].filter((t) => /senha|conta|account|bloquead|anormal|atendimento|tente|excedeu|não existe|nao existe|código|codigo|verif/i.test(t));
    if (msgs.length) return msgs[0];
    return '';
  });
}

// ---------- login ----------
async function login(browser, siteKey, site, user, opts) {
  const ctx = await makeContext(browser, opts);
  const page = await ctx.newPage();
  let ok = false;

  try {
    // entra na raiz (cai na página de registro) e troca para a aba "Login"
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const loginTab = page.locator('.ui-tab--line', { hasText: /Login/ }).first();
    await loginTab.waitFor({ state: 'visible', timeout: 30000 }).catch(() => {});
    await sleep(3000);
    await loginTab.click({ force: true }).catch(() => {});
    await page.locator('#insideLoginSubmitClick').waitFor({ state: 'attached', timeout: 30000 }).catch(() => {});
    await sleep(1500);

    const account = accountField(page);
    const pwd = passwordField(page);
    await account.fill(user.username);
    await pwd.fill(user.password);

    await page.locator('#insideLoginSubmitClick').click({ force: true }).catch(() => {});
    await sleep(2500);
    if (!(await readMarker(page)).loggedIn) await pwd.press('Enter').catch(() => {});

    for (let i = 0; i < 12; i++) {
      if ((await readMarker(page)).loggedIn) break;
      await sleep(1500);
    }

    const marker = await readMarker(page);
    if (marker.loggedIn) {
      const file = sessionFile(siteKey, user.username);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await ctx.storageState({ path: file });
      ok = true;
      const who = marker.realname || marker.email || marker.platformId;
      console.log(`   ✅ LOGADO: ${who}  →  ${file}`);
    } else {
      const b = await blockers(page);
      await page.screenshot({ path: sessionFile(siteKey, user.username) + '.fail.png' }).catch(() => {});
      console.log(`   ❌ FALHOU: ${user.username}${b ? ' — ' + b : ''}`);
    }
  } catch (e) {
    console.log(`   ❌ ERRO: ${user.username} — ${String(e).slice(0, 180)}`);
  }

  await ctx.close();
  return ok;
}

// ---------- restaurar / abrir logado ----------
async function open(browser, siteKey, site, user, opts) {
  const file = sessionFile(siteKey, user.username);
  if (!fs.existsSync(file)) {
    console.log(`   ⚠️  Sem sessão salva para ${user.username}. Rode: node bot.js login ${user.username}`);
    return false;
  }

  const ctx = await makeContext(browser, { ...opts, storageState: file });
  const page = await ctx.newPage();
  let ok = false;

  try {
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    for (let i = 0; i < 10; i++) {
      if ((await readMarker(page)).loggedIn) break;
      await sleep(1500);
    }
    const marker = await readMarker(page);
    const shot = file.replace(/\.json$/, '.png');
    if (marker.loggedIn) {
      await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
      ok = true;
      const who = marker.realname || marker.email || marker.platformId;
      console.log(`   ✅ JÁ LOGADO: ${who}  (prova: ${shot})`);
    } else {
      await page.screenshot({ path: shot.replace(/\.png$/, '.fail.png') }).catch(() => {});
      console.log(`   ❌ Sessão expirada/inválida para ${user.username}`);
    }
  } catch (e) {
    console.log(`   ❌ ERRO: ${user.username} — ${String(e).slice(0, 180)}`);
  }

  await ctx.close();
  return ok;
}

// ---------- CLI ----------
function listConfig(config) {
  console.log('Sites / usuários / sessão salva:\n');
  for (const [siteKey, site] of Object.entries(config)) {
    console.log(`▸ [${siteKey}] ${site.label} — ${site.url}`);
    for (const u of site.users) {
      const saved = hasSession(siteKey, u.username) ? '• sessão salva' : '(sem sessão)';
      console.log(`    - ${u.username}  ${saved}`);
    }
  }
}

function usage() {
  console.log(`Uso:
  node bot.js list
  node bot.js login <usuario>
  node bot.js login --site <siteKey>
  node bot.js login --all
  node bot.js open <usuario>
  node bot.js open --all

Opções: --headed (janela visível)  --tiny (viewport pequeno)
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === 'help' || args[0] === '--help') return usage();

  const config = loadConfig();
  const cmd = args[0];
  const opts = { headed: args.includes('--headed'), tiny: args.includes('--tiny') };
  const rest = args.slice(1).filter((a) => !a.startsWith('--'));

  if (cmd === 'list') return listConfig(config);

  // resolve alvo(s)
  let targets = [];
  if (args.includes('--all')) {
    targets = Object.entries(config).flatMap(([siteKey, site]) => site.users.map((u) => ({ siteKey, site, user: u })));
  } else if (args.includes('--site')) {
    const siteKey = args[args.indexOf('--site') + 1];
    if (!config[siteKey]) { console.log(`Site "${siteKey}" não encontrado. Use: node bot.js list`); return; }
    targets = config[siteKey].users.map((u) => ({ siteKey, site: config[siteKey], user: u }));
  } else if (rest[0]) {
    const hit = findUser(config, rest[0]);
    if (!hit) { console.log(`Usuário "${rest[0]}" não encontrado em accounts.json.`); return; }
    targets = [hit];
  } else {
    return usage();
  }

  const browser = await chromium.launch({
    headless: !opts.headed,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });

  const started = Date.now();
  for (const t of targets) {
    console.log(`\n▶ ${config[t.siteKey].label} — ${t.user.username}  (${t.site.url})`);
    if (cmd === 'login') await login(browser, t.siteKey, t.site, t.user, opts);
    else if (cmd === 'open') await open(browser, t.siteKey, t.site, t.user, opts);
    else return usage();
    await sleep(1200);
  }
  if (cmd === 'login' || cmd === 'open')
    console.log(`\nConcluído em ${((Date.now() - started) / 1000).toFixed(0)}s.`);

  await browser.close();
}

main().catch((e) => {
  console.error('Erro:', e);
  process.exit(1);
});