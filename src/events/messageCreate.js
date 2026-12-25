import { Events, EmbedBuilder, AttachmentBuilder, PermissionsBitField } from 'discord.js';
import { logger } from '../utils/logger.js';
import { getLevelingConfig, getUserLevelData } from '../services/leveling/leveling.js';
import { addXp } from '../services/leveling/xpSystem.js';
import { checkRateLimit } from '../utils/rateLimiter.js';
import { parsePrefixCommand } from '../utils/prefixParser.js';
import { supportsPrefixExecution, executePrefixCommand, resolvePrefixAccessKey } from '../utils/messageAdapter.js';
import { resolveCommandAlias, resolveSubcommandAlias } from '../config/commands/commandAliases.js';
import { getPrefixRestriction } from '../config/commands/prefixRestrictions.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import { getCommandPrefix, getBotMessage, isBotOwner, isCommandCategoryEnabled, isMaintenanceMode } from '../config/bot.js';
import { enforceAbuseProtection, formatCooldownDuration } from '../utils/abuseProtection.js';
import { createEmbed } from '../utils/embeds.js';
import { isCommandEnabled } from '../services/commandAccessService.js';
import { buildVoteRow } from '../utils/suggestionVotes.js';
import {
  getCountingGameConfig,
  saveCountingGameConfig,
  isValidCountingMessage,
  recordCorrectCount,
} from '../services/countingGameService.js';

const MESSAGE_XP_RATE_LIMIT_ATTEMPTS = 12;
const MESSAGE_XP_RATE_LIMIT_WINDOW_MS = 10000;

// ==========================================
// إعدادات الاقتراحات والعروض والصلاحيات
// ==========================================
const SUGGESTION_CHANNEL_ID = '1437792846907183165';
const OFFERS_CHANNEL_IDS = new Set([
  '1435618260581355603',
  '1525244109470695555',
  '1525308016730312714',
  '1525243825121923383',
  '1525243892264472729',
  '1509592290300137683',
  '1524895972763766845',
]);

const DIVIDER_LINE_GIF =
  'https://cdn.discordapp.com/attachments/1391737614926614588/1555914383253708850/standard-1.gif?backend=b2&ex=6ac2ea70&is=6ac198f0&hm=15533f388cc6ffddc683615e6f416376bd0bd16b83a7ec36e905c0037bc320d7&';

const START_EMOJI_FULL = '<:moderator:1519524179396005908>';
const SUGGESTION_TIMEZONE = 'Asia/Riyadh';

const REQUIRED_ROLE_ID = '1414751141706731691';
const TARGET_VOICE_CHANNEL_ID = '1391735874924052560';

const MEMBER_COUNT_CHANNEL_ID = '1408480160377737319';
const BOT_VOICE_CHANNEL_ID = '1391735874924052560';
const MIN_RENAME_GAP = 5 * 60 * 1000;

const STAFF_ONLY_REPLIES = new Set(['خط', 'تفضل']);

const TAFADDAL_REPLY = `> **السلام عليڪم**
> **هـنـا طـاقـم عمـل**

> **معـڪ الـعضو <@1382453552081010709> ڪيف يمكـنـني خدمتك :**
https://cdn.discordapp.com/attachments/1399176418415607870/1468651951339339796/1339174610775703626.gif?ex=6984cc37&is=69837ab7&hm=72ae6401246f68cb693b3517d083d6d3ffcfc00ff35d561f5c7628cf48469052&`;

const CLAN_TAG_REPLY = '𝐃𝐳𝐓𝐩 |';

const TAQDIM_REPLY = `**مرحبًا بالجميع،**

**إذا كنت ترغب في الحصول على رتبة Seller، يجب أن يكون لديك 7 Feedbacks على الأقل.**

**أما إذا كنت ترغب في التقديم للانضمام إلى فريق الإ، يمكنك تعبئة استمارة التقديم من**

(   [𝐀𝐩𝐩𝐥𝐲・𝐓𝐞𝐚𝐦](https://forms.gle/w3V2eweKrrTy7DaR6)   )

**يرجى التأكد من تعبئة الاستمارة بالمعلومات المطلوبة بشكل صحيح.**`;

const IALAN_REPLY = `**وي خوتي لعزاز 🤍<:emoji141:1495087751152926872>**

**أي واحد حاب يدير **Partnership** مع سيرفرو، يقدر يفتح **Ticket** بكل سهولة، ويشوف الشروط الموجودة هنا:**
https://discord.com/channels/1343103634761715755/1536436773020897311

**وبالنسبة للي حاب يدير **Advertisement** لسيرفرو، هاذي هي الأسعار:**

**قائمة الأسعار:**

**يومين:** 10 آلاف دج  20M Credit

**4 أيام:** 20 ألف دج  40M Credit

**6 أيام:** 50 ألف دج  80M Credit

**8 أيام:** 80 ألف دج  100M Credit

**10 أيام:** 100 ألف دج 120M Credit

**للحجز أو الاستفسار:**

**تواصل معنا في الخاص أو افتح Ticket**

**نتشرفو بخدمتكم، ونتمنّاو نكونو عند حسن ظنكم دائمًا. 🤍<:emoji141:1495087751152926872>**`;

let migrateHandler = null;
let migrateLoadTried = false;

async function runMigrateCommand(message) {
  if (!migrateLoadTried) {
    migrateLoadTried = true;
    try {
      const mod = await import('../utils/channelMigrator.js');
      migrateHandler = mod.handleMigrateCommand;
    } catch (error) {
      logger.error('channelMigrator.js failed to load, the migrate command is disabled:', error);
    }
  }
  return migrateHandler ? migrateHandler(message) : false;
}

let voiceLib = null;
let voiceLoadTried = false;

async function getVoiceLib() {
  if (voiceLib || voiceLoadTried) return voiceLib;
  voiceLoadTried = true;
  try {
    voiceLib = await import('@discordjs/voice');
  } catch (error) {
    logger.error('@discordjs/voice failed to load, voice features are disabled. Run: npm i @discordjs/voice sodium-native', error);
  }
  return voiceLib;
}

let serverTasksStarted = false;
let lastCounterUpdate = 0;
let counterTimer = null;

async function updateMemberCount(client) {
  try {
    const channel = await client.channels.fetch(MEMBER_COUNT_CHANNEL_ID);
    if (!channel) return;

    const name = `Members: ${channel.guild.memberCount}`;
    if (channel.name === name) return;

    await channel.setName(name, 'تحديث عدد الأعضاء');
    lastCounterUpdate = Date.now();
  } catch (error) {
    logger.error('updateMemberCount failed:', error);
  }
}

function scheduleCounterUpdate(client) {
  if (counterTimer) return;
  const wait = Math.max(0, MIN_RENAME_GAP - (Date.now() - lastCounterUpdate));
  counterTimer = setTimeout(async () => {
    counterTimer = null;
    await updateMemberCount(client);
  }, wait);
}

async function joinBotVoice(client) {
  try {
    const voice = await getVoiceLib();
    if (!voice) return;
    const { joinVoiceChannel, getVoiceConnection, entersState, VoiceConnectionStatus } = voice;

    const channel = await client.channels.fetch(BOT_VOICE_CHANNEL_ID);
    if (!channel?.isVoiceBased()) return;
    if (getVoiceConnection(channel.guild.id)) return;

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });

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

function startServerTasks(client) {
  if (serverTasksStarted) return;
  serverTasksStarted = true;

  updateMemberCount(client);
  setInterval(() => updateMemberCount(client), 10 * 60 * 1000);

  client.on(Events.GuildMemberAdd, () => scheduleCounterUpdate(client));
  client.on(Events.GuildMemberRemove, () => scheduleCounterUpdate(client));

  joinBotVoice(client);

  setInterval(async () => {
    try {
      const voice = await getVoiceLib();
      if (!voice) return;
      const channel = await client.channels.fetch(BOT_VOICE_CHANNEL_ID).catch(() => null);
      if (!channel) return;
      const conn = voice.getVoiceConnection(channel.guild.id);
      if (!conn || conn.state.status === voice.VoiceConnectionStatus.Destroyed) {
        await joinBotVoice(client);
      }
    } catch (error) {
      logger.error('voice health check failed:', error);
    }
  }, 60 * 1000);
}

export default {
  name: Events.MessageCreate,
  async execute(message, client) {
    try {
      startServerTasks(client);
      if (message.author.bot || !message.guild) return;

      logger.debug(`Message received from ${message.author.tag}: ${message.content}`);

      if (await runMigrateCommand(message)) return;

      const countingProcessed = await handleCountingGame(message, client);
      if (countingProcessed) return;

      if (message.channel.id === SUGGESTION_CHANNEL_ID) {
        await handleSuggestion(message);
        return;
      }

      if (OFFERS_CHANNEL_IDS.has(message.channel.id)) {
        await handleOffer(message);
        return;
      }

      if (await handleEmbedCommand(message)) return;

      handleAutoResponse(message);

      if (await handleStaffDirectCommands(message)) return;

      await handlePrefixCommand(message, client);
      await handleLeveling(message, client);
    } catch (error) {
      logger.error('Error in messageCreate event:', error);
    }
  },
};

function hasRequiredRoleOrHigher(member, guild) {
  if (!member || !guild) return false;
  if (member.id === guild.ownerId || member.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return true;
  }
  const requiredRole = guild.roles.cache.get(REQUIRED_ROLE_ID);
  if (!requiredRole) return member.roles.cache.has(REQUIRED_ROLE_ID);
  return member.roles.highest.position >= requiredRole.position;
}

async function handleStaffDirectCommands(message) {
  try {
    const content = message.content.trim();
    if (!content) return false;

    const parts = content.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const staffCommands = new Set(['تف', 'مسح', 'رول', 'سكت', 'سحب']);
    if (!staffCommands.has(cmd)) return false;

    if (!hasRequiredRoleOrHigher(message.member, message.guild)) {
      await message.reply({
        content: `❌ هذا الأمر متاح فقط لأصحاب رتبة <@&${REQUIRED_ROLE_ID}> وما فوقها.`,
        allowedMentions: { parse: [] },
      }).catch(() => {});
      return true;
    }

    if (cmd === 'تف') {
      const targetMember = message.mentions.members.first();
      if (!targetMember) {
        await message.reply('❌ منشن العضو الذي تريد حظره، مثال: `تف @عضو سبب الحظر`').catch(() => {});
        return true;
      }
      if (!targetMember.bannable) {
        await message.reply('❌ لا أستطيع حظر هذا العضو (رتبته أعلى من رتبتي أو يملك صلاحيات أعلى).').catch(() => {});
        return true;
      }
      const reason = parts.slice(2).join(' ').trim() || 'لم يتم تحديد سبب';
      await targetMember.ban({ reason: `${reason} | بواسطة ${message.author.tag}` });
      await message.reply(`✅ تم حظر **${targetMember.user.tag}** بنجاح.\n**السبب:** ${reason}`).catch(() => {});
      return true;
    }

    if (cmd === 'مسح') {
      const amount = parseInt(parts[1], 10);
      if (!amount || isNaN(amount) || amount < 1 || amount > 1000) {
        await message.reply('❌ اكتب عدداً صحيحاً من الرسائل بين **1** و **1000**، مثال: `مسح 100`').catch(() => {});
        return true;
      }
      await message.delete().catch(() => {});

      let remaining = amount;
      let totalDeleted = 0;

      while (remaining > 0) {
        const batchSize = Math.min(remaining, 100);
        const fetched = await message.channel.messages.fetch({ limit: batchSize }).catch(() => null);
        if (!fetched || fetched.size === 0) break;

        const fourteenDaysAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
        const deletable = fetched.filter(m => m.createdTimestamp > fourteenDaysAgo);
        if (deletable.size === 0) break;

        const deleted = await message.channel.bulkDelete(deletable, true).catch(() => null);
        const deletedCount = deleted ? deleted.size : 0;
        totalDeleted += deletedCount;

        if (deletedCount < batchSize) break;
        remaining -= deletedCount;
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, 600));
      }

      const confirmMsg = await message.channel.send(`🧹 تم مسح **${totalDeleted}** رسالة بنجاح.`).catch(() => null);
      if (confirmMsg) setTimeout(() => confirmMsg.delete().catch(() => {}), 4000);
      return true;
    }

    if (cmd === 'رول') {
      if (parts.length === 1) {
        await message.reply(
          `📌 **شرح أمر الرول:**\n` +
          `• لإعطاء رتبة لعضو، اكتب: \`رول @العضو @الرتبة\`\n` +
          `• تأكد أن رتبة البوت أعلى من الرتبة التي تريد إعطاؤها.`
        ).catch(() => {});
        return true;
      }
      const targetMember = message.mentions.members.first();
      const targetRole = message.mentions.roles.first();
      if (!targetMember || !targetRole) {
        await message.reply('❌ يجب منشن العضو والرتبة معاً، مثال: `رول @عضو @رتبة`\nأو اكتب `رول` فقط لمعرفة الشرح.').catch(() => {});
        return true;
      }
      const botMember = message.guild.members.me;
      if (botMember && targetRole.position >= botMember.roles.highest.position) {
        await message.reply('❌ لا أستطيع إعطاء هذه الرتبة لأنها أعلى من رتبتي أو مساوية لها.').catch(() => {});
        return true;
      }
      if (targetMember.roles.cache.has(targetRole.id)) {
        await message.reply(`ℹ️ العضو **${targetMember.user.tag}** يملك رتبة **${targetRole.name}** بالفعل.`).catch(() => {});
        return true;
      }
      await targetMember.roles.add(targetRole, `إعطاء رتبة بواسطة ${message.author.tag}`);
      await message.reply(`✅ تم إعطاء رتبة **${targetRole.name}** إلى **${targetMember.user.tag}**.`).catch(() => {});
      return true;
    }

    if (cmd === 'سكت') {
      const targetMember = message.mentions.members.first();
      if (!targetMember) {
        await message.reply('❌ منشن العضو، مثال: `سكت @عضو 10m إزعاج` (المدد: `s` ثواني، `m` دقائق، `h` ساعات، `d` أيام)').catch(() => {});
        return true;
      }
      if (!targetMember.moderatable) {
        await message.reply('❌ لا أستطيع إعطاء تايم أوت لهذا العضو.').catch(() => {});
        return true;
      }
      let durationMs = 10 * 60 * 1000;
      let reasonStartIndex = 2;
      const durationMatch = parts[2]?.toLowerCase().match(/^(\d+)(s|m|h|d)$/);
      if (durationMatch) {
        const value = parseInt(durationMatch[1], 10);
        const multipliers = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };
        durationMs = value * multipliers[durationMatch[2]];
        reasonStartIndex = 3;
      }
      const maxTimeoutMs = 28 * 24 * 60 * 60 * 1000;
      if (durationMs <= 0 || durationMs > maxTimeoutMs) {
        await message.reply('❌ المدة يجب أن تكون بين ثانية واحدة و **28 يوماً**.').catch(() => {});
        return true;
      }
      const reason = parts.slice(reasonStartIndex).join(' ').trim() || 'لم يتم تحديد سبب';
      await targetMember.timeout(durationMs, `${reason} | بواسطة ${message.author.tag}`);
      await message.reply(`🔇 تم إعطاء **${targetMember.user.tag}** تايم أوت بنجاح.\n**السبب:** ${reason}`).catch(() => {});
      return true;
    }

    if (cmd === 'سحب') {
      const targetMember = message.mentions.members.first();
      if (!targetMember) {
        await message.reply('❌ منشن العضو الذي تريد سحبه، مثال: `سحب @عضو`').catch(() => {});
        return true;
      }
      if (!targetMember.voice?.channel) {
        await message.reply('❌ العضو المذكور غير متواجد في أي روم صوتي حالياً.').catch(() => {});
        return true;
      }
      const voiceChannel = message.guild.channels.cache.get(TARGET_VOICE_CHANNEL_ID);
      if (!voiceChannel) {
        await message.reply('❌ الروم الصوتي المحدد غير موجود في السيرفر.').catch(() => {});
        return true;
      }
      await targetMember.voice.setChannel(voiceChannel, `سحب بواسطة ${message.author.tag}`);
      await message.reply(`🔊 تم سحب **${targetMember.user.tag}** إلى <#${TARGET_VOICE_CHANNEL_ID}> بنجاح.`).catch(() => {});
      return true;
    }

    return false;
  } catch (error) {
    logger.error('Error in handleStaffDirectCommands:', error);
    await message.reply('❌ حدث خطأ أثناء تنفيذ الأمر. تأكد من صلاحيات البوت وترتيب رتبه.').catch(() => {});
    return true;
  }
}

export async function handleOffer(message) {
  try {
    if (!message.content?.trim() && message.attachments.size === 0) return;
    await message.channel.send({ content: DIVIDER_LINE_GIF });
  } catch (error) {
    logger.error('Error in handleOffer:', error);
  }
}

async function handleSuggestion(message) {
  try {
    const rawText = message.content.trim();
    if (!rawText && message.attachments.size === 0) return;

    const displayName = message.member?.displayName || message.author.username;
    const avatar = message.author.displayAvatarURL({ extension: 'png', size: 256 });
    const unix = Math.floor(Date.now() / 1000);

    const footerDate = new Date().toLocaleString('en-GB', {
      timeZone: SUGGESTION_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).replace(',', '');

    const safeText = (rawText || '—').replace(/`/g, 'ˋ').slice(0, 1000);

    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle(`${START_EMOJI_FULL} **New Suggestion!**`)
      .addFields(
        { name: '**Status**', value: '**Under Review**', inline: true },
        { name: '**User**', value: `**<@${message.author.id}>**`, inline: true },
        { name: '**Time**', value: `**<t:${unix}:f>**`, inline: true },
        { name: '**Suggestion**', value: `\`\`\`\n${safeText}\n\`\`\`` },
      )
      .setFooter({ text: `Suggestion sent by : ${displayName} • ${footerDate}`, iconURL: avatar });

    const files = [];
    const image = message.attachments.find(a => a.contentType?.startsWith('image/'));
    if (image) {
      const ext = (image.name?.split('.').pop() || 'png').toLowerCase();
      const fileName = `suggestion.${ext}`;
      files.push(new AttachmentBuilder(image.url, { name: fileName }));
      embed.setThumbnail(`attachment://${fileName}`);
    } else {
      embed.setThumbnail(avatar);
    }

    await message.channel.send({ embeds: [embed], components: [buildVoteRow(0, 0)], files });
    await message.delete().catch(() => {});
  } catch (error) {
    logger.error('Error handling suggestion:', error);
  }
}

async function handleEmbedCommand(message) {
  const raw = message.content.trim();
  if (!raw.startsWith('تصميم')) return false;

  const rest = raw.slice('تصميم'.length).trim();
  if (!rest) {
    await message.reply('اكتب هكذا: `تصميم العنوان | النص`').catch(() => {});
    return true;
  }

  const [first, ...others] = rest.split('|');
  const hasTitle = others.length > 0;
  const title = hasTitle ? first.trim() : null;
  const description = (hasTitle ? others.join('|') : first).trim();

  if (!description) {
    await message.reply('❌ اكتب نصًا بعد `|`').catch(() => {});
    return true;
  }

  const embed = new EmbedBuilder().setColor(0x1e1f22).setDescription(description.slice(0, 4096));
  if (title) embed.setTitle(title.slice(0, 256));

  const image = message.attachments.find(a => a.contentType?.startsWith('image/'));
  if (image) embed.setImage(image.url);

  await message.channel.send({ embeds: [embed] }).catch(() => {});
  await message.delete().catch(() => {});
  return true;
}

async function handleJoinVoice(message) {
  const voice = await getVoiceLib();
  if (!voice) {
    await message.reply('❌ ميزة الصوت غير متاحة حالياً (المكتبة غير منصّبة).').catch(() => {});
    return;
  }
  const { joinVoiceChannel, entersState, VoiceConnectionStatus } = voice;
  const voiceChannel = message.member?.voice?.channel;
  if (!voiceChannel) {
    await message.reply('❌ لازم تكون داخل روم صوتي أول.').catch(() => {});
    return;
  }
  const perms = voiceChannel.permissionsFor(message.guild.members.me);
  if (!perms?.has(['Connect', 'Speak'])) {
    await message.reply('❌ ما عندي صلاحية الدخول لهذا الروم.').catch(() => {});
    return;
  }
  try {
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: message.guild.id,
      adapterCreator: message.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    await message.reply(`✅ دخلت **${voiceChannel.name}**`).catch(() => {});
  } catch (error) {
    logger.error('join voice failed:', error);
    await message.reply('❌ ما قدرت أدخل الروم.').catch(() => {});
  }
}

function handleAutoResponse(message) {
  try {
    const content = message.content.trim().toLowerCase();
    if (STAFF_ONLY_REPLIES.has(content) && !hasRequiredRoleOrHigher(message.member, message.guild)) return;

    if (content === 'ip') message.reply('144.217.62.159:7777').catch(() => {});
    else if (content === 'fayt') message.reply('pr.sampdroid.app:7777').catch(() => {});
    else if (content === 'خط') message.reply(DIVIDER_LINE_GIF).catch(() => {});
    else if (content === 'رابط') message.reply('𝐃𝐙  𝐓𝐎𝐏  | 𝐌𝐎𝐃𝐒  2𝐊\nhttps://discord.gg/CdGddfWQZq').catch(() => {});
    else if (content === 'تفضل') message.reply(TAFADDAL_REPLY).catch(() => {});
    else if (content === 'شعار' || content === 'شعهار') message.reply(CLAN_TAG_REPLY).catch(() => {});
    else if (content === 'تقديم') message.reply(TAQDIM_REPLY).catch(() => {});
    else if (content === 'اعلان' || content === 'إعلان') message.reply(IALAN_REPLY).catch(() => {});
    else if (content === 'come in, my friend' && hasRequiredRoleOrHigher(message.member, message.guild)) {
      handleJoinVoice(message);
    }
  } catch (error) {
    logger.error('Error handling auto response:', error);
  }
}

async function handlePrefixCommand(message, client) {
  try {
    const guildConfig = await getGuildConfig(client, message.guild.id);
    const prefix = guildConfig?.prefix || getCommandPrefix();
    const parsed = parsePrefixCommand(message.content, prefix);
    if (!parsed) return;

    let { commandName, args } = parsed;
    const musicPrefixShortcut = commandName.toLowerCase();
    const MUSIC_PREFIX_SHORTCUTS = new Set(['leave', 'pause', 'resume', 'skip', 'stop', 'volume']);
    if (MUSIC_PREFIX_SHORTCUTS.has(musicPrefixShortcut)) {
      commandName = 'music';
      args = [musicPrefixShortcut, ...args];
    }

    const resolvedCommandName = resolveCommandAlias(commandName);
    const command = client.commands.get(resolvedCommandName);
    if (!command) return;

    if (isMaintenanceMode() && !isBotOwner(message.author.id)) {
      await message.channel.send({
        embeds: [createEmbed({ title: 'Maintenance Mode', description: getBotMessage('maintenanceMode'), color: 'warning' })],
      }).catch(() => {});
      return;
    }

    if (!isCommandCategoryEnabled(command.category)) {
      await message.channel.send({
        embeds: [createEmbed({ title: 'Feature Disabled', description: getBotMessage('commandDisabled'), color: 'error' })],
      }).catch(() => {});
      return;
    }

    const restriction = getPrefixRestriction(command, args, resolveSubcommandAlias);
    if (!supportsPrefixExecution(command) || restriction.blocked) {
      if (restriction.blocked && restriction.reason) {
        await message.channel.send({
          embeds: [createEmbed({
            title: 'Slash Command Only',
            description: `${restriction.reason}\nUse \`/${resolvedCommandName}\` instead.`,
            color: 'info',
          })],
        }).catch(() => {});
      }
      return;
    }

    if (!(await isCommandEnabled(client, message.guild.id, resolvePrefixAccessKey(command.data, args), command.category))) {
      await message.channel.send({
        embeds: [createEmbed({ title: 'Command Disabled', description: 'This command has been disabled for this server.', color: 'error' })],
      }).catch(() => {});
      return;
    }

    const abuseProtection = await enforceAbuseProtection(
      { guildId: message.guild.id, user: message.author },
      command,
      resolvedCommandName,
    );
    if (!abuseProtection.allowed) {
      const formattedCooldown = formatCooldownDuration(abuseProtection.remainingMs);
      await message.channel.send({
        embeds: [createEmbed({
          title: 'Command Cooldown',
          description: `This command is on cooldown. Please wait ${formattedCooldown} before trying again.`,
          color: 'error',
        })],
      }).catch(() => {});
      return;
    }

    await executePrefixCommand(command, message, args, client, prefix, guildConfig);
  } catch (error) {
    logger.error('Error handling prefix command:', error);
  }
}

async function handleCountingGame(message, client) {
  try {
    const config = await getCountingGameConfig(client, message.guild.id);
    if (!config.enabled || !config.channelId || message.channel.id !== config.channelId) return false;

    const content = message.content.trim();
    const validCount = isValidCountingMessage(content, config);
    const invalidAttempt = !validCount || message.author.id === config.lastUserId;

    if (invalidAttempt) {
      await message.delete().catch(() => {});
      await saveCountingGameConfig(client, message.guild.id, {
        ...config,
        nextNumber: 1,
        lastUserId: null,
        currentStreak: 0,
      });

      const failureMessage = await message.channel.send(`❌ Count broken by <@${message.author.id}>. The sequence has been reset to **1**.`);
      setTimeout(() => failureMessage.delete().catch(() => {}), 10000);
      return true;
    }

    await recordCorrectCount(client, message.guild.id, message.author.id);
    return true;
  } catch (error) {
    logger.error('Error handling counting game:', error);
    return false;
  }
}

async function handleLeveling(message, client) {
  try {
    const rateLimitKey = `xp-event:${message.guild.id}:${message.author.id}`;
    const allowed = await checkRateLimit(rateLimitKey, MESSAGE_XP_RATE_LIMIT_ATTEMPTS, MESSAGE_XP_RATE_LIMIT_WINDOW_MS);
    if (!allowed) return;

    const config = await getLevelingConfig(client, message.guild.id);
    if (!config?.enabled) return;

    await getUserLevelData(client, message.guild.id, message.author.id);
    await addXp(client, message.guild.id, message.author.id, message);
  } catch (error) {
    logger.error('Error handling leveling:', error);
  }
}
