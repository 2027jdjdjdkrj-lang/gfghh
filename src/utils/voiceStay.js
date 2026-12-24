import { Events } from 'discord.js';
import { logger } from './logger.js';

const VOICE_CHANNEL_ID = '1415546159417655346';
const RECONNECT_DELAY_MS = 5000;
const CHECK_INTERVAL_MS = 60_000;

let voiceLib = null;
let started = false;
let connecting = false;

async function loadVoice() {
  if (voiceLib) return voiceLib;
  try {
    voiceLib = await import('@discordjs/voice');
    return voiceLib;
  } catch (err) {
    logger.error('[voiceStay] @discordjs/voice غير منصّب:', err);
    return null;
  }
}

async function joinTargetVoice(client) {
  if (connecting) return;
  connecting = true;

  try {
    const voice = await loadVoice();
    if (!voice) return;

    const { joinVoiceChannel, getVoiceConnection, entersState, VoiceConnectionStatus } = voice;
    const channel = await client.channels.fetch(VOICE_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isVoiceBased()) {
      logger.error(`[voiceStay] الروم الصوتي ${VOICE_CHANNEL_ID} غير موجود أو ليس صوتياً.`);
      return;
    }

    const existing = getVoiceConnection(channel.guild.id);
    if (existing && existing.joinConfig.channelId === channel.id) return;

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        try { connection.destroy(); } catch {}
        setTimeout(() => joinTargetVoice(client), RECONNECT_DELAY_MS);
      }
    });
  } catch (err) {
    logger.error('[voiceStay] فشل دخول الروم الصوتي:', err);
  } finally {
    connecting = false;
  }
}

export function startVoiceStay(client) {
  if (started) return;
  started = true;

  client.once(Events.ClientReady, () => {
    joinTargetVoice(client);
    setInterval(() => joinTargetVoice(client), CHECK_INTERVAL_MS);
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    if (oldState.member?.id !== client.user?.id && newState.member?.id !== client.user?.id) return;
    if (newState.channelId !== VOICE_CHANNEL_ID) {
      setTimeout(() => joinTargetVoice(client), RECONNECT_DELAY_MS);
    }
  });
}
