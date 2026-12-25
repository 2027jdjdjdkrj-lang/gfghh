import { Events, EmbedBuilder, AttachmentBuilder, PermissionsBitField, ChannelType } from 'discord.js';
import { joinVoiceChannel, getVoiceConnection } from '@discordjs/voice';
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
import {
  getCountingGameConfig,
  saveCountingGameConfig,
  isValidCountingMessage,
  recordCorrectCount,
} from '../services/countingGameService.js';
import { buildVoteRow } from '../utils/suggestionVotes.js';

const MESSAGE_XP_RATE_LIMIT_ATTEMPTS = 12;
const MESSAGE_XP_RATE_LIMIT_WINDOW_MS = 10000;

// ==========================================
// إعدادات الخدمات المخصصة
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
const DIVIDER_FALLBACK = '────────────────────────────────────';
const START_EMOJI_FULL = '<:moderator:1519524179396005908>';
const SUGGESTION_TIMEZONE = 'Asia/Riyadh';

const REQUIRED_ROLE_ID = '1414751141706731691';
const TARGET_VOICE_CHANNEL_ID = '1391735874924052560';
const RESTRICTED_REPLY_ROLE_ID = REQUIRED_ROLE_ID;
const RESTRICTED_REPLY_CHANNEL_ID = null;

const MEMBER_COUNT_CHANNEL_ID = '1408480160377737319';
const AUTO_VOICE_CHANNEL_ID = '1391735874924052560';

const STAFF_ONLY_REPLIES = new Set(['خط', 'تفضل']);

const TAFADDAL_REPLY = `> **السلام عليڪم**
> **هـنـا طـاقـم عمـل**

> **معـڪ الـعضو <@1382453552081010709> ڪيف يمكـنـني خدمتك :**
https://cdn.discordapp.com/attachments/1399176418415607870/1468651951339339796/1339174610775703626.gif?ex=6984cc37&is=69837ab7&hm=72ae6401246f68cb693b3517d083d6d3ffcfc00ff35d561f5c7628cf48469052&`;

const CLAN_TAG_REPLY = '𝐃𝐳𝐓𝐩 |';

const TAQDIM_REPLY = `**مرحبًا بالجميع،**

**إذا كنت ترغب في الحصول على رتبة Seller، يجب أن يكون لديك 7 Feedbacks على الأقل.**

**أما إذا كنت ترغب في التقديم للانضمام إلى فريق الإدارة، يمكنك تعبئة استمارة التقديم من**

( [𝐀𝐩𝐩𝐥𝐲・𝐓𝐞𝐚𝐦](https://forms.gle/w3V2eweKrrTy7DaR6) )

**يرجى التأكد من تعبئة الاستمارة بالمعلومات المطلوبة بشكل صحيح.**`;

const IALAN_REPLY = `**وي خوتي لعزاز 🤍<:emoji141:1495087751152926872>**

**أي واحد حاب يدير Partnership مع سيرفرو، يقدر يفتح Ticket بكل سهولة، ويشوف الشروط الموجودة هنا:**
https://discord.com/channels/1343103634761715755/1536436773020897311

**وبالنسبة للي حاب يدير Advertisement لسيرفرو، هاذي هي الأسعار:**

**قائمة الأسعار:**
**يومين:** 10 آلاف دج | 20M Credit
**4 أيام:** 20 ألف دج | 40M Credit
**6 أيام:** 50 ألف دج | 80M Credit
**8 أيام:** 80 ألف دج | 100M Credit
**10 أيام:** 100 ألف دج | 120M Credit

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

let lastMemberRenameAt = 0;
let pendingMemberRenameTimer = null;

export async function syncMemberCountChannel(guild, channelId = MEMBER_COUNT_CHANNEL_ID) {
  if (!guild || !channelId) return;
  try {
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) return;

    const targetName = `Members: ${guild.memberCount}`;
    if (channel.name === targetName) return;

    const cooldownMs = 5 * 60 * 1000;
    const elapsed = Date.now() - lastMemberRenameAt;
    if (elapsed < cooldownMs) {
      if (!pendingMemberRenameTimer) {
        pendingMemberRenameTimer = setTimeout(() => {
          pendingMemberRenameTimer = null;
          syncMemberCountChannel(guild, channelId);
        }, cooldownMs - elapsed);
      }
      return;
    }

    lastMemberRenameAt = Date.now();
    await channel.setName(targetName);
  } catch (error) {
    logger.error('Error syncing member count channel:', error);
  }
}

export function connectBotToVoice(guild, channelId = AUTO_VOICE_CHANNEL_ID) {
  if (!guild || !channelId) return;
  try {
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildVoice) return;

    const existing = getVoiceConnection(guild.id);
    if (existing && existing.joinConfig.channelId === channel.id) return;

    joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });
  } catch (error) {
    logger.error('Error connecting bot to voice channel:', error);
  }
}

async function ensureMember(message) {
  if (message.member) return message.member;
  if (!message.guild) return null;
  return message.guild.members.fetch(message.author.id).catch(() => null);
}

async function hasRoleOrHigher(member, guild, roleId) {
  if (!member || !guild) return false;
  if (member.id === guild.ownerId || member.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return true;
  }
  if (!roleId) return false;

  const targetRole =
    guild.roles.cache.get(roleId) || (await guild.roles.fetch(roleId).catch(() => null));
  if (!targetRole) return member.roles.cache.has(roleId);

  const memberTopPos = member.roles.highest?.position ?? 0;
  return memberTopPos >= targetRole.position;
}

async function sendDivider(target, isReply = false) {
  const sendFn = isReply ? (c) => target.reply(c) : (c) => target.channel.send(c);
  try {
    await sendFn({ content: DIVIDER_LINE_GIF });
  } catch {
    await sendFn({ content: DIVIDER_FALLBACK }).catch(() => {});
  }
}

export default {
  name: Events.MessageCreate,
  async execute(message, client) {
    try {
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
        // لا نعمل return هنا إذا أردت استمرار الـ leveling أو الأوامر، أو أبقِه حسب رغبتك
      }

      if (await handleEmbedCommand(message)) return;

      if (await handleAutoResponse(message)) return;

      if (await handleStaffDirectCommands(message)) return;

      await handlePrefixCommand(message, client);
      await handleLeveling(message, client);
    } catch (error) {
      logger.error('Error in messageCreate event:', error);
    }
  },
};

async function handleOffer(message) {
  try {
    if (!message.content?.trim() && message.attachments.size === 0) return;
    await sendDivider(message, false);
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

    const footerDate = new Date()
      .toLocaleString('en-GB', {
        timeZone: SUGGESTION_TIMEZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
      .replace(',', '');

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
    const image = message.attachments.find((a) => a.contentType?.startsWith('image/'));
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

  const image = message.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (image) embed.setImage(image.url);

  await message.channel.send({ embeds: [embed] }).catch(() => {});
  await message.delete().catch(() => {});
  return true;
}

async function handleAutoResponse(message) {
  try {
    const content = message.content.trim().toLowerCase();

    if (STAFF_ONLY_REPLIES.has(content)) {
      const member = await ensureMember(message);
      if (!(await hasRoleOrHigher(member, message.guild, RESTRICTED_REPLY_ROLE_ID))) return false;
      if (RESTRICTED_REPLY_CHANNEL_ID && message.channel.id !== RESTRICTED_REPLY_CHANNEL_ID) return false;
    }

    if (content === 'ip') {
      await message.reply('144.217.62.159:7777').catch(() => {});
      return true;
    }
    if (content === 'fayt') {
      await message.reply('pr.sampdroid.app:7777').catch(() => {});
      return true;
    }
    if (content === 'خط') {
      await sendDivider(message, true);
      return true;
    }
    if (content === 'رابط') {
      await message.reply('𝐃𝐙  𝐓𝐎𝐏  | 𝐌𝐎𝐃𝐒  2𝐊\nhttps://discord.gg/CdGddfWQZq').catch(() => {});
      return true;
    }
    if (content === 'تفضل') {
      await message.reply(TAFADDAL_REPLY).catch(() => {});
      return true;
    }
    if (content === 'شعار' || content === 'شعهار') {
      await message.reply(CLAN_TAG_REPLY).catch(() => {});
      return true;
    }
    if (content === 'تقديم') {
      await message.reply(TAQDIM_REPLY).catch(() => {});
      return true;
    }
    if (content === 'اعلان' || content === 'إعلان') {
      await message.reply(IALAN_REPLY).catch(() => {});
      return true;
    }
    if (content === 'come in, my friend') {
      const member = await ensureMember(message);
      if (!(await hasRoleOrHigher(member, message.guild, REQUIRED_ROLE_ID))) return false;
      const voiceChannel = member?.voice?.channel;
      if (voiceChannel) {
        connectBotToVoice(message.guild, voiceChannel.id);
        return true;
      }
    }

    return false;
  } catch (error) {
    logger.error('Error handling auto response:', error);
    return false;
  }
}

async function handleStaffDirectCommands(message) {
  try {
    const content = message.content.trim();
    if (!content) return false;

    const parts = content.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const staffCommands = new Set(['تف', 'مسح', 'رول', 'سكت', 'سحب']);
    if (!staffCommands.has(cmd)) return false;

    const member = await ensureMember(message);
    if (!(await hasRoleOrHigher(member, message.guild, REQUIRED_ROLE_ID))) {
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
        await message.reply('❌ لا أستطيع حظر هذا العضو.').catch(() => {});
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
        await message.reply('❌ اكتب عدداً صحيحاً بين **1** و **1000**.').catch(() => {});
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
        const deletable = fetched.filter((m) => m.createdTimestamp > fourteenDaysAgo);
        if (deletable.size === 0) break;
        const deleted = await message.channel.bulkDelete(deletable, true).catch(() => null);
        const deletedCount = deleted ? deleted.size : 0;
        totalDeleted += deletedCount;
        if (deletedCount < batchSize) break;
        remaining -= deletedCount;
        if (remaining > 0) await new Promise((r) => setTimeout(r, 600));
      }
      const confirmMsg = await message.channel.send(`🧹 تم مسح **${totalDeleted}** رسالة بنجاح.`).catch(() => null);
      if (confirmMsg) setTimeout(() => confirmMsg.delete().catch(() => {}), 4000);
      return true;
    }

    if (cmd === 'رول') {
      const targetMember = message.mentions.members.first();
      const targetRole = message.mentions.roles.first();
      if (!targetMember || !targetRole) {
        await message.reply('❌ مثال: `رول @عضو @رتبة`').catch(() => {});
        return true;
      }
      await targetMember.roles.add(targetRole, `إعطاء رتبة بواسطة ${message.author.tag}`);
      await message.reply(`✅ تم إعطاء رتبة **${targetRole.name}** إلى **${targetMember.user.tag}**.`).catch(() => {});
      return true;
    }

    if (cmd === 'سكت') {
      const targetMember = message.mentions.members.first();
      if (!targetMember || !targetMember.moderatable) {
        await message.reply('❌ منشن عضواً يمكن إعطاؤه تايم أوت.').catch(() => {});
        return true;
      }
      let durationMs = 10 * 60 * 1000;
      let reasonStartIndex = 2;
      const durationMatch = parts[2]?.toLowerCase().match(/^(\d+)(s|m|h|d)$/);
      if (durationMatch) {
        const multipliers = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
        durationMs = parseInt(durationMatch[1], 10) * multipliers[durationMatch[2]];
        reasonStartIndex = 3;
      }
      const reason = parts.slice(reasonStartIndex).join(' ').trim() || 'لم يتم تحديد سبب';
      await targetMember.timeout(durationMs, `${reason} | بواسطة ${message.author.tag}`);
      await message.reply(`🔇 تم إعطاء **${targetMember.user.tag}** تايم أوت.`).catch(() => {});
      return true;
    }

    if (cmd === 'سحب') {
      const targetMember = message.mentions.members.first();
      const voiceChannel = message.guild.channels.cache.get(TARGET_VOICE_CHANNEL_ID);
      if (!targetMember?.voice?.channel || !voiceChannel) {
        await message.reply('❌ تأكد من وجود العضو في روم صوتي ومن صحة الروم المستهدف.').catch(() => {});
        return true;
      }
      await targetMember.voice.setChannel(voiceChannel, `سحب بواسطة ${message.author.tag}`);
      await message.reply(`🔊 تم سحب **${targetMember.user.tag}** إلى <#${TARGET_VOICE_CHANNEL_ID}>.`).catch(() => {});
      return true;
    }

    return false;
  } catch (error) {
    logger.error('Error in handleStaffDirectCommands:', error);
    return true;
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
    if (!config.enabled || !config.channelId || message.channel.id !== config.channelId) {
      return false;
    }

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

      const failureMessage = await message.channel.send(
        `❌ Count broken by <@${message.author.id}>. The sequence has been reset to **1**.`
      );
      setTimeout(() => {
        failureMessage.delete().catch(() => {});
      }, 10000);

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
    const canProcess = await checkRateLimit(rateLimitKey, MESSAGE_XP_RATE_LIMIT_ATTEMPTS, MESSAGE_XP_RATE_LIMIT_WINDOW_MS);
    if (!canProcess) return;

    const levelingConfig = await getLevelingConfig(client, message.guild.id);
    if (!levelingConfig?.enabled) return;

    if (levelingConfig.ignoredChannels?.includes(message.channel.id)) return;

    if (levelingConfig.ignoredRoles?.length > 0) {
      const member = await message.guild.members.fetch(message.author.id).catch(() => null);
      if (member && member.roles.cache.some((role) => levelingConfig.ignoredRoles.includes(role.id))) return;
    }

    if (levelingConfig.blacklistedUsers?.includes(message.author.id)) return;
    if (!message.content || message.content.trim().length === 0) return;

    const userData = await getUserLevelData(client, message.guild.id, message.author.id);
    const cooldownTime = levelingConfig.xpCooldown || 60;
    const now = Date.now();
    if (now - (userData.lastMessage || 0) < cooldownTime * 1000) return;

    const minXP = levelingConfig.xpRange?.min || levelingConfig.xpPerMessage?.min || 15;
    const maxXP = levelingConfig.xpRange?.max || levelingConfig.xpPerMessage?.max || 25;
    const safeMinXP = Math.max(1, minXP);
    const safeMaxXP = Math.max(safeMinXP, maxXP);

    let finalXP = Math.floor(Math.random() * (safeMaxXP - safeMinXP + 1)) + safeMinXP;
    if (levelingConfig.xpMultiplier && levelingConfig.xpMultiplier > 1) {
      finalXP = Math.floor(finalXP * levelingConfig.xpMultiplier);
    }

    const result = await addXp(client, message.guild, message.member, finalXP);
    if (result?.leveledUp) {
      logger.info(`${message.author.tag} leveled up to level ${result.level} in ${message.guild.name}`);
    }
  } catch (error) {
    logger.error('Error handling leveling for message:', error);
  }
}
