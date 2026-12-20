'use strict';
// Region connection. Two modes:
//  - 'app' (default): the Surfshark (or any VPN) app runs alongside Belvedere.
//    Belvedere manages nothing; before opening a service marked for a region it
//    checks which country the connection exits in and says so if it is wrong.
//  - 'wireguard' (advanced): Belvedere routes the marked services itself
//    through a WireGuard server without changing the rest of the PC. wireproxy (github.com/pufferffish/wireproxy, ISC licence)
// runs the WireGuard tunnel in user space and exposes it as a local SOCKS5
// proxy; only the routed services' browser sessions use that proxy.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const store = require('./store');
const log = require('./logger');

let child = null;
let port = null;
let starting = null;

const dir = () => path.join(app.getPath('userData'), 'tunnel');
const wgFile = () => path.join(dir(), 'wireguard.conf');
const proxyFile = () => path.join(dir(), 'wireproxy.conf');

function binary() {
  const name = process.platform === 'win32' ? 'wireproxy.exe' : 'wireproxy';
  const candidates = [
    path.join(process.resourcesPath || '', 'wireproxy', name),
    path.join(__dirname, '..', '..', 'vendor', 'wireproxy', name)
  ];
  return candidates.find(f => fs.existsSync(f)) || null;
}

function config() {
  const t = store.get('tunnel');
  return { ...t, mode: t.mode || (t.configured ? 'wireguard' : 'app'), country: t.country || 'IT', services: t.services || [] };
}

// Which country a session's traffic leaves from, via Cloudflare's public trace page.
async function where(ses, ms = 6000) {
  const res = await ses.fetch('https://www.cloudflare.com/cdn-cgi/trace', { cache: 'no-store', signal: AbortSignal.timeout(ms) });
  const text = await res.text();
  const field = k => (text.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] || null;
  return { country: field('loc'), ip: field('ip') };
}

// Checks a WireGuard file has what a client connection needs; returns its endpoint host.
function parseWireGuard(text) {
  const has = re => re.test(text);
  if (!has(/^\s*\[Interface\]/mi) || !has(/^\s*PrivateKey\s*=/mi) || !has(/^\s*\[Peer\]/mi) || !has(/^\s*PublicKey\s*=/mi)) throw new Error('NOT_WIREGUARD');
  const endpoint = (text.match(/^\s*Endpoint\s*=\s*(\S+)/mi) || [])[1];
  if (!endpoint) throw new Error('NOT_WIREGUARD');
  return endpoint.replace(/:\d+$/, '');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

function waitForPort(p, ms = 8000) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.connect(p, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => { sock.destroy(); if (Date.now() > until) reject(new Error('TUNNEL_START_FAILED')); else setTimeout(attempt, 200); });
    };
    attempt();
  });
}

async function importConfig(file, name) {
  const text = await fs.promises.readFile(file, 'utf8');
  const endpoint = parseWireGuard(text);
  const bin = binary();
  if (!bin) throw new Error('TUNNEL_MISSING');
  await stop();
  await fs.promises.mkdir(dir(), { recursive: true });
  await fs.promises.writeFile(wgFile(), text, { mode: 0o600 });
  store.update('tunnel', t => ({ ...t, mode: 'wireguard', configured: true, endpoint, name: (name || '').trim() || t.name || 'VPN' }));
  log.info(`Region connection imported (${endpoint})`);
  return status();
}

async function removeConfig() {
  await stop();
  await fs.promises.rm(dir(), { recursive: true, force: true });
  store.update('tunnel', t => ({ ...t, mode: 'app', configured: false, endpoint: null }));
  return status();
}

// Starts the tunnel if needed; resolves to the local SOCKS5 port.
async function ensure() {
  if (child && port) return port;
  if (starting) return starting;
  starting = (async () => {
    const t = config();
    const bin = binary();
    if (!t.configured || !fs.existsSync(wgFile())) throw new Error('TUNNEL_NOT_CONFIGURED');
    if (!bin) throw new Error('TUNNEL_MISSING');
    const p = await freePort();
    await fs.promises.writeFile(proxyFile(), `WGConfig = ${wgFile().replace(/\\/g, '/')}\n\n[Socks5]\nBindAddress = 127.0.0.1:${p}\n`, { mode: 0o600 });
    const proc = spawn(bin, ['-s', '-c', proxyFile()], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
    proc.on('exit', code => {
      if (child === proc) { child = null; port = null; }
      if (code) log.warn(`Region connection stopped (code ${code}): ${stderr.trim().split('\n').pop() || ''}`);
    });
    child = proc;
    try { await waitForPort(p); } catch (err) { proc.kill(); child = null; throw err; }
    port = p;
    log.info('Region connection started');
    return p;
  })().finally(() => { starting = null; });
  return starting;
}

async function stop() {
  if (child) { const proc = child; child = null; port = null; proc.kill(); }
}

function setServices(ids) {
  store.update('tunnel', t => ({ ...t, services: [...new Set(ids)] }));
  return status();
}

function setName(name) {
  store.update('tunnel', t => ({ ...t, name: String(name || '').trim().slice(0, 30) || 'VPN' }));
  return status();
}

function setMode(mode) {
  if (!['app', 'wireguard'].includes(mode)) throw new Error('BAD_MODE');
  if (mode === 'app') stop();
  store.update('tunnel', t => ({ ...t, mode }));
  return status();
}

function setCountry(code) {
  if (!/^[A-Z]{2}$/.test(code || '')) throw new Error('BAD_COUNTRY');
  store.update('tunnel', t => ({ ...t, country: code }));
  return status();
}

// Belvedere routes the service itself (WireGuard mode only).
const routes = id => { const t = config(); return Boolean(t.mode === 'wireguard' && t.configured && t.services.includes(id)); };
// The country a service should open from, or null.
const expects = id => { const t = config(); return t.services.includes(id) ? t.country : null; };

function status() {
  const t = config();
  return { mode: t.mode, country: t.country, configured: Boolean(t.configured), name: t.name, endpoint: t.endpoint, services: t.services, running: Boolean(child && port), available: Boolean(binary()) };
}

module.exports = { importConfig, removeConfig, ensure, stop, setServices, setName, setMode, setCountry, routes, expects, where, status, parseWireGuard };
