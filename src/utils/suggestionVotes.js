import fs from 'node:fs';
import path from 'node:path';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

// ايدي الإيموجيات (الرقم الأخير)
export const UP_EMOJI = '1573676877745225859';    // صح
export const DOWN_EMOJI = '1573676851396612106';  // غلط

const FILE = path.join(process.cwd(), 'data', 'suggestionVotes.json');

let useFallbackEmoji = false;
export function enableEmojiFallback() {
  useFallbackEmoji = true;
}

let cache = null;

function normalizeData(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const cleaned = {};
  for (const [messageId, entry] of Object.entries(raw)) {
    cleaned[messageId] = {
      up: Array.isArray(entry?.up) ? [...new Set(entry.up.map(String))] : [],
      down: Array.isArray(entry?.down) ? [...new Set(entry.down.map(String))] : [],
    };
  }
  return cleaned;
}

function load() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = normalizeData(raw);
  } catch {
    cache = {};
  }
  return cache;
}

function save(data) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmpFile = `${FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, FILE);
  } catch (error) {
    console.error('suggestionVotes: failed to save votes to disk:', error.message);
  }
}

export function buildVoteRow(up = 0, down = 0, forceFallback = false) {
  const fallback = useFallbackEmoji || forceFallback;
  const upEmoji = fallback ? '👍' : { id: UP_EMOJI };
  const downEmoji = fallback ? '👎' : { id: DOWN_EMOJI };

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('sug_up')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(upEmoji)
      .setLabel(String(up)),
    new ButtonBuilder()
      .setCustomId('sug_down')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(downEmoji)
      .setLabel(String(down)),
  );
}

export function toggleVote(messageId, userId, type) {
  const data = load();
  const key = String(messageId);
  const uid = String(userId);

  if (!data[key] || !Array.isArray(data[key].up) || !Array.isArray(data[key].down)) {
    data[key] = { up: [], down: [] };
  }

  const entry = data[key];
  const voteType = type === 'down' ? 'down' : 'up';
  const otherType = voteType === 'up' ? 'down' : 'up';

  entry[otherType] = entry[otherType].filter((id) => id !== uid);

  let action;
  if (entry[voteType].includes(uid)) {
    entry[voteType] = entry[voteType].filter((id) => id !== uid);
    action = 'removed';
  } else {
    entry[voteType].push(uid);
    action = 'added';
  }

  save(data);
  return { action, up: entry.up.length, down: entry.down.length };
}
