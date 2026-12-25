import { Events, EmbedBuilder, AttachmentBuilder } from 'discord.js';
import { logger } from '../utils/logger.js';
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
import { handleMigrateCommand } from '../utils/channelMigrator.js';
import { handleOffer } from './interactionCreate.js';
import { joinStayChannel } from '../utils/voiceKeeper.js';
import { sendFeedbackPanel, sendFeedbackStats } from '../utils/feedbackSystem.js';

// ==========================================
// إعدادات نظام الاقتراحات
// ==========================================
const SUGGESTION_CHANNEL_ID = '1437792846907183165';

// رومات العروض (أي روم تضيف ايديه هنا يشتغل فيه نظام العروض)
const OFFERS_CHANNEL_IDS = new Set([
  '1435618260581355603',
  '1525244109470695555',
  '1525308016730312714',
  '1525243825121923383',
  '1525243892264472729',
  '1509592290300137683',
  '1524895972763766845',
]);

// إيموجي يظهر في بداية نص الاقتراح وأوامر الإدارة
const START_EMOJI_FULL = '<:moderator:1519524179396005908>';
const MOD = START_EMOJI_FULL;

// المنطقة الزمنية للوقت اللي يظهر في أسفل الاقتراح (غيّرها لو تبي)
const SUGGESTION_TIMEZONE = 'Asia/Riyadh';

// ==========================================
// إعدادات أوامر الإدارة
// ==========================================

// الرول الوحيد اللي يقدر يستخدم أوامر الإدارة (بدون الرولات اللي فوقه)
const STAFF_ROLE_ID = '1414751141706731691';

// الروم الصوتي اللي يسحب له أمر "سحب"
const PULL_VOICE_CHANNEL_ID = '1391735874924052560';

const MAX_CLEAR = 1000;
const MAX_CLEAR_PAGES = 30;                      // حد أقصى لصفحات الرسائل اللي يفحصها أمر المسح
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;      // 10 دقايق لو ما حددت مدة
const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000; // أقصى مدة يسمح فيها ديسكورد (28 يوم)

// الكلمات اللي تشغّل كل أمر (تقدر تغيرها أو تضيف كلمات)
const WORDS = {
  ban: ['تف', 'بان'],
  clear: ['مسح'],
  role: ['رول'],
  timeout: ['سكت', 'ميوت'],
  pull: ['سحب'],
  join: ['ادخل'],
  feedbackPanel: ['فيدباك'],
  feedbackStats: ['تقييمات'],
};

// ==========================================
// نقطة الدخول الرئيسية للحدث
// ==========================================
export default {
  name: Events.MessageCreate,
  async execute(message, client) {
    try {
      // تجاهل البوتات والرسائل الخاصة
      if (message.author.bot || !message.guild) return;

      // نقل الصور بين الرومات: نقل #القديم #الجديد (لصاحب الرول فقط)
      if (await handleMigrateCommand(message)) return;

      // 0. أوامر الإدارة أول شي (تشتغل في أي روم، حتى العروض والاقتراحات)
      // تف / مسح / رول / سكت / سحب / ادخل  (لصاحب الرول فقط)
      if (await handleModerationCommand(message)) return;

      // 0.5 نظام الاقتراحات
      if (message.channel.id === SUGGESTION_CHANNEL_ID) {
        await handleSuggestion(message);
        return; // ما نكمل للردود التلقائية أو الأوامر داخل روم الاقتراحات
      }

      // 0.7 نظام العروض (كل رومات العروض) - لصاحب الرول فقط
      if (OFFERS_CHANNEL_IDS.has(message.channel.id)) {
        if (isStaff(message.member)) await handleOffer(message);
        return;
      }

      // 1. معالج الردود التلقائية (يعمل فوراً)
      handleAutoResponse(message);

      // 2. معالج الأوامر العادية
      await handlePrefixCommand(message, client);
    } catch (error) {
      logger.error('Error in messageCreate event:', error);
    }
  },
};

// ==========================================
// دالة الاقتراحات
// ==========================================
async function handleSuggestion(message) {
  try {
    const rawText = message.content.trim();

    // لو الرسالة فاضية تماماً (بدون نص ولا مرفقات) نتجاهلها
    if (!rawText && message.attachments.size === 0) return;

    const displayName = message.member?.displayName || message.author.username;
    const avatar = message.author.displayAvatarURL({ extension: 'png', size: 256 });
    const unix = Math.floor(Date.now() / 1000);

    // الوقت بصيغة: 26/11/2026 14:03
    const footerDate = new Date().toLocaleString('en-GB', {
      timeZone: SUGGESTION_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).replace(',', '');

    // نص الاقتراح داخل بلوك كود (مع تنظيفه وقص الطويل)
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
      .setFooter({
        text: `Suggestion sent by : ${displayName} • ${footerDate}`,
        iconURL: avatar,
      });

    // الصورة المرفقة تظهر على اليمين (مصغرة)، وإلا نعرض صورة الشخص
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

    // نرسل الاقتراح أول (يعيد رفع الصورة)، وبعدها نحذف رسالة الشخص
    await message.channel.send({
      embeds: [embed],
      components: [buildVoteRow(0, 0)],
      files,
    });
    await message.delete().catch(() => {});
  } catch (error) {
    logger.error('Error handling suggestion:', error);
  }
}

// ==========================================
// دوال مساعدة لأوامر الإدارة
// ==========================================
function say(message, text) {
  return message.channel
    .send({ content: `${MOD} ${text}`, allowedMentions: { parse: [] } })
    .catch(() => null);
}

// هل الشخص عنده هذا الرول بالضبط؟ (فقط، بدون الرولات اللي فوقه)
function isStaff(member) {
  if (!member) return false;
  return member.roles.cache.has(STAFF_ROLE_ID);
}

// هل المنفّذ يقدر يتصرف على الهدف (رتبته أعلى من رتبة الهدف)؟
function canActOn(author, target) {
  if (author.guild.ownerId === author.id) return true;
  if (target.id === target.guild.ownerId) return false;
  return author.roles.highest.position > target.roles.highest.position;
}

// يجيب أول عضو منشنه الشخص
async function getTarget(message) {
  const user = message.mentions.users.first();
  if (!user) return null;
  const cached = message.mentions.members?.get(user.id);
  if (cached) return cached;
  return message.guild.members.fetch(user.id).catch(() => null);
}

// يحول 10m / 2h / 1d / 30s (أو بالعربي: د / س / ي / ث) إلى ميلي ثانية
function parseDuration(text) {
  if (!text) return DEFAULT_TIMEOUT_MS;
  const m = text.trim().toLowerCase().match(/^(\d+)\s*(s|m|h|d|ث|د|س|ي)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] || 'm';
  const mult = {
    s: 1000, 'ث': 1000,
    m: 60000, 'د': 60000,
    h: 3600000, 'س': 3600000,
    d: 86400000, 'ي': 86400000,
  }[unit];
  const ms = n * mult;
  if (!ms || ms <= 0) return null;
  return Math.min(ms, MAX_TIMEOUT_MS);
}

function formatDuration(ms) {
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const parts = [];
  if (d) parts.push(`${d} يوم`);
  if (h) parts.push(`${h} ساعة`);
  if (m) parts.push(`${m} دقيقة`);
  if (s && !d && !h) parts.push(`${s} ثانية`);
  return parts.join(' و ') || '0';
}

// ==========================================
// أوامر الإدارة
// ==========================================

// تف @عضو  →  حظر
async function cmdBan(message) {
  const user = message.mentions.users.first();
  if (!user) return false; // بدون منشن نتجاهل

  if (user.id === message.author.id) return say(message, '**ما تقدر تحظر نفسك**');
  if (user.id === message.client.user.id) return say(message, '**ما أقدر أحظر نفسي**');

  const target = await getTarget(message);
  if (target) {
    if (!canActOn(message.member, target)) {
      return say(message, '**ما تقدر تحظر عضو رتبته مثل رتبتك أو أعلى**');
    }
    if (!target.bannable) {
      return say(message, '**ما أقدر أحظره، رتبته أعلى من رتبة البوت أو ما عندي صلاحية**');
    }
  }

  await message.guild.members.ban(user.id, { reason: `Banned by ${message.author.tag}` });
  return say(message, `**تم حظر <@${user.id}> بنجاح**`);
}

// مسح 500  →  يمسح رسائل الأعضاء فقط (ولا يمسح رسائل البوتات)
async function cmdClear(message, args) {
  const n = parseInt(args[0], 10);
  if (!n || n < 1) {
    return say(message, `**الاستخدام:** \`مسح 100\` (من 1 إلى ${MAX_CLEAR} رسالة)`);
  }

  const amount = Math.min(n, MAX_CLEAR);
  await message.delete().catch(() => {});

  let total = 0;
  let remaining = amount;
  let lastId;
  let pages = 0;

  while (remaining > 0 && pages < MAX_CLEAR_PAGES) {
    pages++;

    const fetched = await message.channel.messages.fetch({
      limit: 100,
      ...(lastId ? { before: lastId } : {}),
    });
    if (fetched.size === 0) break;

    lastId = fetched.last().id;

    // نستبعد رسائل البوتات تماماً ولا نمسحها
    const userMessages = fetched
      .filter(m => !m.author.bot)
      .first(remaining);

    if (userMessages.length > 0) {
      const deleted = await message.channel.bulkDelete(userMessages, true);
      total += deleted.size;
      remaining -= deleted.size;
    }

    // إذا وصلنا لرسائل أقدم من 14 يوم و bulkDelete ما مسحها، نوقف لتجنب حلقة لا نهائية
    const hasOldMessages = fetched.some(m => !m.author.bot && (Date.now() - m.createdTimestamp) > 14 * 86400000);
    if (hasOldMessages && userMessages.length > 0) break;
  }

  const notice = await say(message, `**تم مسح ${total} رسالة (بدون المساس برسائل البوتات)**`);
  setTimeout(() => notice?.delete().catch(() => {}), 5000);
  return true;
}

// رول @عضو @رول  →  يعطي الرول
async function cmdRole(message) {
  const role = message.mentions.roles.first();
  const target = role ? await getTarget(message) : null;

  if (!role || !target) {
    return say(
      message,
      '**طريقة الاستخدام:**\n' +
      'اكتب `رول` ثم منشن العضو ثم منشن الرول.\n' +
      'مثال: `رول @العضو @الرول`\n' +
      'وبيعطيه البوت الرول.',
    );
  }

  const isOwner = message.guild.ownerId === message.author.id;

  if (role.managed || role.id === message.guild.id) {
    return say(message, '**هذا الرول ما ينعطى (رول بوت أو @everyone)**');
  }
  if (!isOwner && role.position >= message.member.roles.highest.position) {
    return say(message, '**ما تقدر تعطي رول رتبته مثل رتبتك أو أعلى**');
  }
  if (!role.editable) {
    return say(message, '**ما أقدر أعطي هذا الرول، رتبته أعلى من رتبة البوت**');
  }
  if (target.roles.cache.has(role.id)) {
    return say(message, `**<@${target.id}> عنده الرول <@&${role.id}> من قبل**`);
  }

  await target.roles.add(role, `Role given by ${message.author.tag}`);
  return say(message, `**تم إعطاء <@&${role.id}> لـ <@${target.id}>**`);
}

// سكت @عضو 10m  /  ميوت @عضو 1h  →  تايم أوت
async function cmdTimeout(message, args) {
  const target = await getTarget(message);
  if (!target) return false; // بدون منشن نتجاهل

  if (target.id === message.author.id) return say(message, '**ما تقدر تسكّت نفسك**');

  if (!canActOn(message.member, target)) {
    return say(message, '**ما تقدر تسكّت عضو رتبته مثل رتبتك أو أعلى**');
  }
  if (!target.moderatable) {
    return say(message, '**ما أقدر أسكّته، رتبته أعلى من رتبة البوت أو ما عندي صلاحية**');
  }

  const durationArg = args.find(a => !a.startsWith('<@'));
  const ms = parseDuration(durationArg);
  if (!ms) {
    return say(message, '**مدة غير صحيحة.** أمثلة: `سكت @العضو 10m` أو `1h` أو `2d` (m دقايق، h ساعات، d أيام)');
  }

  await target.timeout(ms, `Timeout by ${message.author.tag}`);
  return say(message, `**تم إسكات <@${target.id}> لمدة ${formatDuration(ms)}**`);
}

// سحب @عضو  →  يسحبه للروم الصوتي
async function cmdPull(message) {
  const target = await getTarget(message);
  if (!target) return false; // بدون منشن نتجاهل

  const channel =
    message.guild.channels.cache.get(PULL_VOICE_CHANNEL_ID) ||
    (await message.guild.channels.fetch(PULL_VOICE_CHANNEL_ID).catch(() => null));

  if (!channel) return say(message, '**ما لقيت الروم الصوتي، تأكد من الايدي**');

  if (!target.voice.channel) {
    return say(message, '**العضو مو داخل روم صوتي، ما أقدر أسحبه**');
  }

  await target.voice.setChannel(channel, `Pulled by ${message.author.tag}`);
  return say(message, `**تم سحب <@${target.id}> إلى <#${channel.id}>**`);
}

// ادخل  →  البوت يدخل الروم الصوتي المحدد في voiceKeeper.js (الكلمة لحالها بدون شي بعدها)
async function cmdJoin(message, args) {
  if (args.length > 0) return false; // لو فيه كلام بعد "ادخل" نتجاهل (كلام عادي)

  const ok = await joinStayChannel(message.client, true);
  return say(
    message,
    ok ? '**تم دخول الروم الصوتي**' : '**ما قدرت أدخل الروم الصوتي، تأكد من الايدي والصلاحيات**',
  );
}

// فيدباك  →  ينشر لوحة الفيدباك في الروم (الكلمة لحالها)
async function cmdFeedbackPanel(message, args) {
  if (args.length > 0) return false;
  return sendFeedbackPanel(message);
}

// تقييمات  →  إحصائيات الفيدباك (الكلمة لحالها)
async function cmdFeedbackStats(message, args) {
  if (args.length > 0) return false;
  return sendFeedbackStats(message);
}

const HANDLERS = {
  ban: cmdBan,
  clear: cmdClear,
  role: cmdRole,
  timeout: cmdTimeout,
  pull: cmdPull,
  join: cmdJoin,
  feedbackPanel: cmdFeedbackPanel,
  feedbackStats: cmdFeedbackStats,
};

// كلمة → أمر
const LOOKUP = new Map();
for (const [name, words] of Object.entries(WORDS)) {
  for (const w of words) LOOKUP.set(w, HANDLERS[name]);
}

// ترجع true لو تعاملت مع الرسالة
async function handleModerationCommand(message) {
  try {
    const [cmd, ...args] = message.content.trim().split(/\s+/);
    const handler = LOOKUP.get(cmd);
    if (!handler) return false;

    // غير الإدارة: نتجاهل بدون أي رد
    if (!isStaff(message.member)) return false;

    const result = await handler(message, args);
    return result !== false;
  } catch (error) {
    logger.error('Error handling moderation command:', error);
    await say(message, '**صار خطأ وأنا أنفذ الأمر، غالباً صلاحيات البوت ناقصة**');
    return true;
  }
}

// ==========================================
// دالة الرد التلقائي (نظيفة وتعمل بدون توقف)
// ==========================================
function handleAutoResponse(message) {
  try {
    const content = message.content.trim().toLowerCase();

    if (content === 'ip') {
      message.reply('144.217.62.159:7777').catch(() => {});
    } else if (content === 'fayt') {
      message.reply('pr.sampdroid.app:7777').catch(() => {});
    } else if (content === 'خط') {
      message.reply('https://cdn.discordapp.com/attachments/1391737614926614588/1555914383253708850/standard-1.gif?backend=b2&ex=6ac2ea70&is=6ac198f0&hm=15533f388cc6ffddc683615e6f416376bd0bd16b83a7ec36e905c0037bc320d7&').catch(() => {});
    } else if (content === 'رابط') {
      message.reply('𝐃𝐙  𝐓𝐎𝐏  | 𝐌𝐎𝐃𝐒  2𝐊\nhttps://discord.gg/CdGddfWQZq').catch(() => {});
    }
  } catch (error) {
    logger.error('Error handling auto response:', error);
  }
}

// ==========================================
// معالج أوامر البريفكس
// ==========================================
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
        embeds: [createEmbed({
          title: 'Maintenance Mode',
          description: getBotMessage('maintenanceMode'),
          color: 'warning',
        })],
      }).catch(() => {});
      return;
    }

    if (!isCommandCategoryEnabled(command.category)) {
      await message.channel.send({
        embeds: [createEmbed({
          title: 'Feature Disabled',
          description: getBotMessage('commandDisabled'),
          color: 'error',
        })],
      }).catch(() => {});
      return;
    }

    const restriction = getPrefixRestriction(command, args, resolveSubcommandAlias);
    if (!supportsPrefixExecution(command) || restriction.blocked) {
      if (restriction.blocked && restriction.reason) {
        const embed = createEmbed({
          title: 'Slash Command Only',
          description: `${restriction.reason}\nUse \`/${resolvedCommandName}\` instead.`,
          color: 'info',
        });
        await message.channel.send({ embeds: [embed] }).catch(() => {});
      }
      return;
    }

    if (!(await isCommandEnabled(client, message.guild.id, resolvePrefixAccessKey(command.data, args), command.category))) {
      const embed = createEmbed({
        title: 'Command Disabled',
        description: 'This command has been disabled for this server.',
        color: 'error',
      });
      await message.channel.send({ embeds: [embed] }).catch(() => {});
      return;
    }

    const mockInteractionForProtection = {
      guildId: message.guild.id,
      user: message.author,
    };
    const abuseProtection = await enforceAbuseProtection(
      mockInteractionForProtection,
      command,
      resolvedCommandName,
    );
    if (!abuseProtection.allowed) {
      const formattedCooldown = formatCooldownDuration(abuseProtection.remainingMs);
      const embed = createEmbed({
        title: 'Command Cooldown',
        description: `This command is on cooldown. Please wait ${formattedCooldown} before trying again.`,
        color: 'error',
      });
      await message.channel.send({ embeds: [embed] }).catch(() => {});
      return;
    }

    await executePrefixCommand(command, message, args, client, prefix, guildConfig);
  } catch (error) {
    logger.error('Error handling prefix command:', error);
  }
}
