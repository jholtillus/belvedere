'use strict';
// PIN hashing and rating rules. PINs never leave the main process in clear text.
const crypto = require('crypto');

const MOVIE_RATINGS = ['G', 'PG', 'PG-13', 'R', 'NC-17'];
const TV_RATINGS = ['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'];

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pin), salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPin(pin, stored) {
  if (!stored) return true;
  const [saltHex, hashHex] = stored.split(':');
  const hash = crypto.scryptSync(String(pin), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function isAllowed(profile, { type, rating }) {
  if (!profile) return false;
  if (!rating) return profile.kind !== 'kids' || profile.allowLocalUnrated;
  const scale = type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = type === 'tv' ? profile.maxTvRating : profile.maxMovieRating;
  const idx = scale.indexOf(rating);
  if (idx === -1) return profile.kind !== 'kids';
  return idx <= scale.indexOf(limit);
}

// Titles that always ask for the admin PIN (when that safeguard is on), whatever
// the profile: R, NC-17, TV-MA, and anything unrated or with an unknown rating.
const MATURE = new Set(['R', 'NC-17', 'TV-MA', 'X']);
function isMature({ type, rating }) {
  if (!rating) return true;
  const scale = type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  if (MATURE.has(rating)) return true;
  return !scale.includes(rating) && !MOVIE_RATINGS.includes(rating) && !TV_RATINGS.includes(rating);
}

// Permission to play a mature title, granted by the admin PIN and kept for a few hours.
const GRANT_MS = 4 * 60 * 60 * 1000;
const grants = new Map(); // key -> expiry
function grant(keys) { const until = Date.now() + GRANT_MS; for (const k of keys) grants.set(String(k), until); }
function granted(key) { const t = grants.get(String(key)); return Boolean(t && t > Date.now()); }
function clearGrants() { grants.clear(); }

module.exports = { MOVIE_RATINGS, TV_RATINGS, hashPin, verifyPin, isAllowed, isMature, grant, granted, clearGrants };
