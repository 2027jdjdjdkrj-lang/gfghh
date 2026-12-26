import { Events, EmbedBuilder, AttachmentBuilder, PermissionsBitField, ChannelType } from 'discord.js';
import { joinVoiceChannel, getVoiceConnection } from '@discordjs/voice';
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

// ==========================================
// إعدادات نظام الاقتراحات
// ==========================================
const SUGGESTION_CHANNEL_ID = '1437792846907183165';

// ==========================================
// إعدادات نظام العروض (بسيط: خط تحت كل منتج)
// ==========================================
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

// ==========================================
// إعدادات الصلاحيات والأوامر الإدارية السريعة
// ==========================================
const REQUIRED_ROLE_ID = '1414751141706731691';
const TARGET_VOICE_CHANNEL_ID = '1391735874924052560';

// رتبة أمر (تفضل) - يعمل في أي روم بدون أي تقييد روم
const TAFADDAL_ROLE_ID = '1391735874924052560';

// إعدادات عداد الأعضاء والدخول الصوتي (تُستدعى من حدث ready / guildMemberAdd / guildMemberRemove)
const MEMBER_COUNT_CHANNEL_ID = '1408480160377737319';
const AUTO_VOICE_CHANNEL_ID = '1391735874924052560';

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

// تحميل أمر النقل بشكل آمن: لو الملف ناقص أو فيه خطأ، البوت يشتغل عادي ويكتب الخطأ في الـ logs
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

    const targetName = `Members: ${guild.memberCount}`; if (channel.name === targetName) return;  const cooldownMs = 5 * 60 * 1000; const elapsed = Date.now() - lastMemberRenameAt; if (elapsed < cooldownMs) { if (!pendingMemberRenameTimer) { pendingMemberRenameTimer = setTimeout(() => { pendingMemberRenameTimer = null; syncMemberCountChannel(guild, channelId); }, cooldownMs - elapsed); } return; }  lastMemberRenameAt = Date.now(); await channel.setName(targetName); } catch (error) { logger.error('Error syncing member count channel:', error); } }  export function connectBotToVoice(guild, channelId = AUTO_VOICE_CHANNEL_ID) { if (!guild \vert{}\vert{} !channelId) return; try { const channel = guild.channels.cache.get(channelId); if (!channel \vert{}\vert{} channel.type !== ChannelType.GuildVoice) return;  const existing = getVoiceConnection(guild.id); if (existing && existing.joinConfig.channelId === channel.id) return;  joinVoiceChannel({ channelId: channel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, selfMute: false, }); } catch (error) { logger.error('Error connecting bot to voice channel:', error); } }  export default { name: Events.MessageCreate, async execute(message, client) { try { if (message.author.bot \vert{}\vert{} !message.guild) return;  // نقل الصور بين الرومات: نقل  (أو: نقل #القديم #الجديد) if (await runMigrateCommand(message)) return;  if (message.channel.id === SUGGESTION_CHANNEL_ID) { await handleSuggestion(message); return; }  if (OFFERS_CHANNEL_IDS.has(message.channel.id)) { await handleOffer(message); return; }  if (await handleEmbedCommand(message)) return;  if (await handleAutoResponse(message)) return;  const handledStaffCommand = await handleStaffDirectCommands(message); if (handledStaffCommand) return;  await handlePrefixCommand(message, client); } catch (error) { logger.error('Error in messageCreate event:', error); } }, };  async function hasRoleOrHigher(member, guild, roleId) { if (!guild \vert{}\vert{} !roleId) return false;  const resolvedMember = member ?? (await guild.members.fetch(member?.id).catch(() => null)); if (!resolvedMember) return false;  if ( resolvedMember.id === guild.ownerId \vert{}\vert{} resolvedMember.permissions.has(PermissionsBitField.Flags.Administrator) ) { return true; }  if (resolvedMember.roles.cache.has(roleId)) { return true; }  const targetRole = guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null)); if (!targetRole) return false;  return resolvedMember.roles.highest.position >= targetRole.position; }  async function hasRequiredRoleOrHigher(member, guild) { return hasRoleOrHigher(member, guild, REQUIRED_ROLE_ID); }  async function canUseTafaddal(message) { const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null)); return hasRoleOrHigher(member, message.guild, TAFADDAL_ROLE_ID); }  async function handleStaffDirectCommands(message) { try { const content = message.content.trim(); if (!content) return false;  const parts = content.split(/\s+/); const cmd = parts[0].toLowerCase();  const staffCommands = new Set(['تف', 'مسح', 'رول', 'سكت', 'سحب']); if (!staffCommands.has(cmd)) return false;  if (!(await hasRequiredRoleOrHigher(message.member, message.guild))) { await message.reply({ content: `❌ هذا الأمر متاح فقط لأصحاب رتبة <@&${REQUIRED_ROLE_ID}> وما فوقها.`,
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
      await targetMember.ban({ reason: `${reason} \vert{} بواسطة ${message.author.tag}` });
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

        if (remaining > 0) {
          await new Promise(resolve => setTimeout(resolve, 600));
        }
      }

      const confirmMsg = await message.channel.send(`🧹 تم مسح **${totalDeleted}** رسالة بنجاح.`).catch(() => null);
      if (confirmMsg) {
        setTimeout(() => confirmMsg.delete().catch(() => {}), 4000);
      }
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
      await message.reply(`✅ تم إعطاء رتبة **${
