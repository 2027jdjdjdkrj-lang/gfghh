import { Events } from 'discord.js';
import { joinVoiceChannel, VoiceConnectionStatus, entersState } from '@discordjs/voice';
import { logger } from '../utils/logger.js';

const MEMBER_COUNT_CHANNEL_ID = '1408480160377737319';
const BOT_VOICE_CHANNEL_ID = '1391735874924052560';
const MIN_RENAME_GAP = 5 * 60 * 1000; // ديسكورد يسمح بتغيير اسم الروم مرتين كل 10 دقائق فقط

let lastUpdate = 0;
let timer = null;

async function updateMemberCount(client) {
  try {
    const channel = await client.channels.fetch(MEMBER_COUNT_CHANNEL_ID);
    if (!channel) return;

    const name = `Members: ${channel.guild.memberCount}`;
    if (channel.name === name) return;

    await channel.setName(name, 'تحديث عدد الأعضاء');
    lastUpdate = Date.now();
  } catch (error) {
    logger.error('updateMemberCount failed:', error);
  }
}

function scheduleUpdate(client) {
  if (timer) return;
  const wait = Math.max(0, MIN_RENAME_GAP - (Date.now() - lastUpdate));
  timer = setTimeout(async () => {
    timer = null;
    await updateMemberCount(client);
  }, wait);
}

async function joinBotVoice(client) {
  try {
    const channel = await client.channels.fetch(BOT_VOICE_CHANNEL_ID);
    if (!channel?.isVoiceBased()) return;

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });

    // لو انقطع أو انسحب البوت، يرجع تلقائياً
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        connection.destroy();
        setTimeout(() => joinBotVoice(client), 5000);
      }
    });
  } catch (error) {
    logger.error('joinBotVoice failed:', error);
  }
}

export default {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    await updateMemberCount(client);
    setInterval(() => updateMemberCount(client), 10 * 60 * 1000);

    client.on(Events.GuildMemberAdd, () => scheduleUpdate(client));
    client.on(Events.GuildMemberRemove, () => scheduleUpdate(client));

    await joinBotVoice(client);
  },
};
