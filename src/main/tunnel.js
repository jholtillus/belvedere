'use strict';
// Region connection: routes chosen streaming services through a WireGuard VPN
// server (for example a Surfshark server in Italy) without changing the rest of
// the PC's network. wireproxy (github.com/pufferffish/wireproxy, ISC licence)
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

function config() { return store.get('tunnel'); }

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
  store.update('tunnel', t => ({ ...t, configured: true, endpoint, name: (name || '').trim() || t.name || 'VPN' }));
  log.info(`Region connection imported (${endpoint})`);
  return status();
}

async function removeConfig() {
  await stop();
  await fs.promises.rm(dir(), { recursive: true, force: true });
  store.update('tunnel', t => ({ ...t, configured: false, endpoint: null, services: [] }));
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

const routes = id => { const t = config(); return Boolean(t.configured && t.services.includes(id)); };

function status() {
  const t = config();
  return { configured: Boolean(t.configured), name: t.name, endpoint: t.endpoint, services: t.services, running: Boolean(child && port), available: Boolean(binary()) };
}

module.exports = { importConfig, removeConfig, ensure, stop, setServices, setName, routes, status, parseWireGuard };
