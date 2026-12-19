import { AttachmentBuilder, ChannelType, PermissionsBitField } from 'discord.js';
import { logger } from './logger.js';

// ==========================================
// إعدادات نقل الصور بين الرومات
// ==========================================

// الرول (وأي رول فوقه، والأدمن، ومالك السيرفر) اللي يقدر يستخدم الأمر
const REQUIRED_ROLE_ID = '1414751141706731691';

// لو كتبت "نقل" لحاله، ينقل من هذا الروم إلى هذا الروم
const DEFAULT_SOURCE_ID = '1438625938630770851';
const DEFAULT_TARGET_ID = '1583880652128788722';

// كل الصور تنزل باسم وصورة هذا الحساب (عن طريق ويب هوك).
// اتركه فاضي '' لو تبي البوت يرسلها باسمه مع اسم صاحب الصورة تحتها
const IDENTITY_USER_ID = '1130639421167898736';

const MOD = '<:moderator:1519524179396005908>';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // أكبر ملف يرفعه البوت (10MB، الملفات الأكبر تتخطى)
const DELAY_MS = 800;                    // انتظار بين كل صورة والثانية (عشان حدود ديسكورد)
const CAPTION_TIMEZONE = 'Asia/Riyadh';

let running = false; // نقل واحد فقط في نفس الوقت

const sleep = ms => new Promise(r => setTimeout(r, ms));

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|mp4|mov|webm)$/i;

function say(message, text) {
  return message.channel
    .send({ content: `${MOD} ${text}`, allowedMentions: { parse: [] } })
    .catch(() => null);
}

function hasRequiredRoleOrHigher(member, guild) {
  if (!member || !guild) return false;
  if (member.id === guild.ownerId || member.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return true;
  }
  const requiredRole = guild.roles.cache.get(REQUIRED_ROLE_ID);
  if (!requiredRole) return member.roles.cache.has(REQUIRED_ROLE_ID);
  return member.roles.highest.position >= requiredRole.position;
}

// يجيب كل رسائل الروم من الأقدم للأحدث
async function fetchAllMessages(channel) {
  const all = [];
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (batch.size === 0) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return all.reverse();
}

// يطلع كل الصور/الGIF من رسالة (مرفقات + روابط GIF مثل Tenor)
function extractItems(msg) {
  const items = [];

  for (const a of msg.attachments.values()) {
    const isMedia =
      a.contentType?.startsWith('image/') ||
      a.contentType?.startsWith('video/') ||
      MEDIA_EXT.test(a.name || '');
    if (isMedia) {
      items.push({ type: 'file', url: a.url, name: a.name || 'file', size: a.size || 0 });
    }
  }

  if (items.length === 0) {
    const links = new Set();
    for (const e of msg.embeds) {
      if (['gifv', 'image', 'video'].includes(e.type) && e.url) links.add(e.url);
    }
    for (const url of links) items.push({ type: 'link', url });
  }

  return items;
}

// اسم وصورة الحساب اللي تنزل باسمه الصور
async function resolveIdentity(guild) {
  if (!IDENTITY_USER_ID) return null;

  const member = await guild.members.fetch(IDENTITY_USER_ID).catch(() => null);
  const user = member?.user || (await guild.client.users.fetch(IDENTITY_USER_ID).catch(() => null));
  if (!user) return null;

  // ديسكورد يمنع كلمة discord و clyde في أسماء الويب هوك
  const rawName = member?.displayName || user.displayName || user.username;
  const name = rawName.replace(/discord|clyde/gi, '').trim().slice(0, 80) || 'Member';
  const avatar = (member || user).displayAvatarURL({ extension: 'png', size: 256 });

  return { name, avatar };
}

function captionFor(msg) {
  const name = msg.member?.displayName || msg.author?.username || 'Unknown';
  const date = msg.createdAt.toLocaleDateString('en-GB', { timeZone: CAPTION_TIMEZONE });
  return `-# 👤 ${name} • ${date}`;
}

async function repost(target, msg, item, withCaption, webhook, identity) {
  // الطريقة 1: ويب هوك باسم وصورة الحساب المحدد
  if (webhook && identity) {
    const payload = {
      username: identity.name,
      avatarURL: identity.avatar,
      allowedMentions: { parse: [] },
    };
    if (item.type === 'file') {
      payload.files = [new AttachmentBuilder(item.url, { name: item.name })];
    } else {
      payload.content = item.url;
    }
    await webhook.send(payload);
    return;
  }

  // الطريقة 2: البوت نفسه، ويكتب تحت الصورة اسم صاحبها وتاريخها
  const payload = { allowedMentions: { parse: [] } };
  const caption = withCaption ? captionFor(msg) : null;

  if (item.type === 'file') {
    payload.files = [new AttachmentBuilder(item.url, { name: item.name })];
    if (caption) payload.content = caption;
  } else {
    payload.content = caption ? `${caption}\n${item.url}` : item.url;
  }

  const isForum =
    target.type === ChannelType.GuildForum || target.type === ChannelType.GuildMedia;

  if (isForum) {
    const who = msg.member?.displayName || msg.author?.username || 'Image';
    const date = msg.createdAt.toLocaleDateString('en-GB', { timeZone: CAPTION_TIMEZONE });
    await target.threads.create({ name: `${who} • ${date}`.slice(0, 100), message: payload });
  } else {
    await target.send(payload);
  }
}

// ==========================================
// تنفيذ النقل
// ==========================================
async function migrateImages(message, sourceId, targetId) {
  if (running) {
    return say(message, '**فيه عملية نقل شغالة الحين، انتظر لين تخلص**');
  }
  if (sourceId === targetId) {
    return say(message, '**الروم المصدر والروم الهدف نفس الروم**');
  }

  const source = await message.guild.channels.fetch(sourceId).catch(() => null);
  const target = await message.guild.channels.fetch(targetId).catch(() => null);

  if (!source || !target) return say(message, '**ما لقيت واحد من الرومين، تأكد من الايديات**');
  if (!source.messages) return say(message, '**الروم المصدر لازم يكون روم كتابي (مو فويس ولا فورم)**');

  const targetOk =
    target.isTextBased?.() ||
    target.type === ChannelType.GuildForum ||
    target.type === ChannelType.GuildMedia;
  if (!targetOk) return say(message, '**الروم الهدف غير مدعوم**');

  running = true;
  let webhook = null;

  try {
    const status = await say(message, `**جاري قراءة رسائل <#${source.id}>...**`);

    // نجهز الويب هوك (للروم الكتابي العادي فقط)
    let identity = null;
    let webhookNote = '';
    const canWebhook = [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(target.type);

    if (IDENTITY_USER_ID && canWebhook) {
      identity = await resolveIdentity(message.guild);
      if (identity) {
        webhook = await target.createWebhook({ name: 'Image Migrator' }).catch(() => null);
        if (!webhook) {
          identity = null;
          webhookNote = '**ما قدرت أسوي ويب هوك (أحتاج صلاحية Manage Webhooks)، فالصور نزلت باسم البوت**\n';
        }
      } else {
        webhookNote = '**ما لقيت الحساب المحدد، فالصور نزلت باسم البوت**\n';
      }
    } else if (IDENTITY_USER_ID && !canWebhook) {
      webhookNote = '**الروم الهدف فورم/ميديا، فالصور نزلت باسم البوت**\n';
    }

    const messages = await fetchAllMessages(source);
    const work = [];
    for (const msg of messages) {
      const items = extractItems(msg);
      items.forEach((item, i) => work.push({ msg, item, first: i === 0 }));
    }

    if (work.length === 0) {
      await status?.edit({ content: `${MOD} **ما لقيت أي صور أو GIF في <#${source.id}>**` }).catch(() => {});
      return true;
    }

    let done = 0;
    let skipped = 0;
    let failed = 0;

    for (const { msg, item, first } of work) {
      if (item.type === 'file' && item.size > MAX_FILE_BYTES) {
        skipped++;
        continue;
      }
      try {
        await repost(target, msg, item, first, webhook, identity);
        done++;
      } catch (error) {
        failed++;
        logger.error('Channel migrator: failed to repost an item:', error);
      }

      const count = done + skipped + failed;
      if (count % 20 === 0) {
        await status
          ?.edit({ content: `${MOD} **جاري النقل... ${count} / ${work.length}**` })
          .catch(() => {});
      }
      await sleep(DELAY_MS);
    }

    const summary =
      `${MOD} **تم النقل من <#${source.id}> إلى <#${target.id}>**\n` +
      `**تم نقل:** ${done} من ${work.length}\n` +
      (skipped ? `**تخطيت (حجم أكبر من 10MB):** ${skipped}\n` : '') +
      (failed ? `**فشل:** ${failed}\n` : '') +
      webhookNote +
      `**الرسائل الأصلية ما انحذفت.**`;

    await status?.edit({ content: summary, allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  } finally {
    if (webhook) await webhook.delete().catch(() => {});
    running = false;
  }
}

// ==========================================
// الأمر:
//   نقل                      → من الروم الافتراضي إلى الروم الافتراضي
//   نقل #القديم #الجديد      → من وإلى رومات تحددها
// ==========================================
export async function handleMigrateCommand(message) {
  try {
    const first = message.content.trim().split(/\s+/)[0];
    if (first !== 'نقل') return false;
    if (!hasRequiredRoleOrHigher(message.member, message.guild)) return false;

    const ids = [...message.content.matchAll(/\d{17,20}/g)].map(m => m[0]);

    let sourceId;
    let targetId;

    if (ids.length === 0) {
      sourceId = DEFAULT_SOURCE_ID;
      targetId = DEFAULT_TARGET_ID;
    } else if (ids.length >= 2) {
      [sourceId, targetId] = ids;
    } else {
      await say(
        message,
        '**طريقة الاستخدام:**\n' +
        '`نقل` لحاله ينقل من الروم الافتراضي إلى الروم الافتراضي.\n' +
        'أو `نقل #القديم #الجديد` لرومات تحددها.',
      );
      return true;
    }

    await migrateImages(message, sourceId, targetId);
    return true;
  } catch (error) {
    logger.error('Error handling migrate command:', error);
    await say(message, '**صار خطأ وأنا أنقل الصور، غالباً صلاحيات البوت ناقصة**');
    return true;
  }
}
